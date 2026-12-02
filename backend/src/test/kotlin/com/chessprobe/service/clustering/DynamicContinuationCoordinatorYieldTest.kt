package com.chessprobe.service.clustering

import com.chessprobe.domain.Position
import com.chessprobe.repository.PositionRepository
import com.chessprobe.service.StockfishService
import com.chessprobe.service.similarity.SimilarityConcurrencyManager
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.mockito.kotlin.any
import org.mockito.kotlin.doReturn
import org.mockito.kotlin.mock
import org.mockito.kotlin.never
import org.mockito.kotlin.timeout
import org.mockito.kotlin.verify
import java.util.Optional
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread

/** #908: the precompute worker yields to live engine work and never takes a permit itself. */
class DynamicContinuationCoordinatorYieldTest {
    private val positionId = UUID.randomUUID()
    private val manager = SimilarityConcurrencyManager(maxConcurrentSessions = 2)
    private val positionRepository: PositionRepository =
        mock {
            on { findEligiblePositionsForContinuation(any(), any(), any(), any()) } doReturn emptyList()
            on { findById(positionId) } doReturn Optional.empty<Position>()
        }
    private val coordinator =
        testCoordinator(
            mock<StockfishService>(),
            positionRepository = positionRepository,
            queueCapacity = 1,
            concurrencyManager = manager,
        )
    private val release = CountDownLatch(1)

    @AfterEach
    fun shutDown() {
        release.countDown()
        coordinator.destroy()
    }

    private fun holdPermit(): CountDownLatch {
        val held = CountDownLatch(1)
        thread(isDaemon = true) {
            manager.withPermitOrFallback({
                held.countDown()
                release.await()
            }, {})
        }
        assertTrue(held.await(5, TimeUnit.SECONDS))
        return held
    }

    @Test
    fun `the worker starts no position while a permit is held and starts it once released`() {
        holdPermit()

        coordinator.enqueuePositions(listOf(positionId))
        TimeUnit.MILLISECONDS.sleep(900)
        verify(positionRepository, never()).findById(positionId)

        release.countDown()
        verify(positionRepository, timeout(5000)).findById(positionId)
    }

    @Test
    fun `with a full precompute queue and a permit held, a live search is answered and the worker starts nothing`() {
        holdPermit()

        coordinator.enqueuePositions(listOf(positionId, UUID.randomUUID(), UUID.randomUUID()))

        assertTrue(coordinator.getDroppedPositionsCount() >= 1, "the queue (capacity 1) must be full")
        assertEquals("live", manager.withPermitOrFallback({ "live" }, { "CAPACITY_EXCEEDED" }))
        TimeUnit.MILLISECONDS.sleep(700)
        verify(positionRepository, never()).findById(any<UUID>())
    }

    @Test
    fun `shutdown ends a worker that is waiting for the engine to go idle`() {
        holdPermit()
        coordinator.enqueuePositions(listOf(positionId))
        TimeUnit.MILLISECONDS.sleep(2500)

        val started = System.nanoTime()
        coordinator.destroy()

        assertTrue(TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - started) < 1500)
    }

    @Test
    fun `a manager is idle only when no permit is held`() {
        assertTrue(manager.isIdle())
        holdPermit()
        assertFalse(manager.isIdle())
        release.countDown()
        val deadline = System.currentTimeMillis() + 5000
        while (!manager.isIdle() && System.currentTimeMillis() < deadline) TimeUnit.MILLISECONDS.sleep(20)
        assertTrue(manager.isIdle())
    }
}
