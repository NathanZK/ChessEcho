package com.chessprobe.service.clustering

import com.chessprobe.config.PositionClusteringProperties
import com.chessprobe.domain.Position
import com.chessprobe.repository.PositionRepository
import com.chessprobe.repository.clustering.PositionContinuationArtifactRepository
import com.chessprobe.service.StockfishService
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.mockito.kotlin.any
import org.mockito.kotlin.anyOrNull
import org.mockito.kotlin.doAnswer
import org.mockito.kotlin.doReturn
import org.mockito.kotlin.mock
import org.springframework.transaction.support.TransactionTemplate
import java.util.Optional
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

/** Issue #866: shutdown must be prompt when idle without aborting work in flight. */
class DynamicContinuationCoordinatorShutdownTest {
    private val testEngineDigest = "test-engine-digest"
    private val properties = PositionClusteringProperties()
    private val transactionTemplate = TransactionTemplate(RecordingTransactionManager())

    private val coordinator =
        DynamicContinuationCoordinator(
            artifactRepository = mock(),
            positionRepository =
                mock {
                    on { findEligiblePositionsForContinuation(any(), any(), any(), any()) } doReturn emptyList()
                },
            stockfishService = mock(),
            properties = properties,
            transactionTemplate = transactionTemplate,
            engineDigestProvider = { testEngineDigest },
        )

    @Test
    fun `destroy returns promptly when the precompute worker is idle`() {
        Thread.sleep(100) // let the worker finish its startup sweep and block on the empty queue

        val startNanos = System.nanoTime()
        coordinator.destroy()
        val elapsedMillis = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - startNanos)

        assertTrue(elapsedMillis < 500, "destroy took ${elapsedMillis}ms; an idle worker must not delay shutdown")
    }

    @Test
    fun `destroy lets an in-flight computation finish instead of interrupting it`() {
        val position = Position(id = UUID.randomUUID(), fen = "8/8/8/8/8/8/8/R3K2R w KQ - 0 1", hash = "inflight")
        val engineStarted = CountDownLatch(1)
        val releaseEngine = CountDownLatch(1)
        val engineInterrupted =
            java.util.concurrent.atomic
                .AtomicBoolean(false)
        val repo: PositionRepository =
            mock {
                on { findEligiblePositionsForContinuation(any(), any(), any(), any()) } doReturn emptyList()
                on { findById(position.id) } doReturn Optional.of(position)
            }
        val artifacts: PositionContinuationArtifactRepository =
            mock {
                on { insertPendingIfAbsent(any(), any(), any(), any(), any(), any()) } doReturn 1
            }
        val engine: StockfishService =
            mock {
                on { analyzeFullPv(any(), any(), any(), anyOrNull(), any()) } doAnswer {
                    engineStarted.countDown()
                    try {
                        releaseEngine.await(5, TimeUnit.SECONDS)
                    } catch (e: InterruptedException) {
                        engineInterrupted.set(true)
                        throw e
                    }
                    throw IllegalStateException("engine result not needed for this test")
                }
            }
        val busyCoordinator =
            DynamicContinuationCoordinator(
                artifactRepository = artifacts,
                positionRepository = repo,
                stockfishService = engine,
                properties = properties,
                transactionTemplate = transactionTemplate,
                engineDigestProvider = { testEngineDigest },
            )
        busyCoordinator.enqueuePositions(listOf(position.id))
        assertTrue(engineStarted.await(5, TimeUnit.SECONDS), "worker never started the engine search")

        val shutdown = Executors.newSingleThreadExecutor().submit { busyCoordinator.destroy() }
        Thread.sleep(100) // give destroy() time to (wrongly) interrupt the worker
        releaseEngine.countDown()
        shutdown.get(5, TimeUnit.SECONDS)

        assertFalse(engineInterrupted.get(), "shutdown must not abort a computation that is already running")
    }
}
