package com.chessprobe.service

import com.chessprobe.service.similarity.SimilarityConcurrencyManager
import jakarta.persistence.EntityManager
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Test
import org.mockito.kotlin.mock
import java.util.UUID
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class AccountAnalysisQueueTest {
    private val permits = SimilarityConcurrencyManager(1)
    private val queue = AccountAnalysisQueue(permits, mock<EntityManager>(), capacityWaitMs = 50)
    private val account = UUID.randomUUID()
    private val ran = CopyOnWriteArrayList<String>()

    @AfterEach
    fun shutdown() = queue.shutdown()

    @Test
    fun `runs one job per account in order, and a second submit of a key joins it`() {
        val release = CountDownLatch(1)
        submit("first", release)
        submit("first")
        submit("second")
        val otherAccount = UUID.randomUUID()
        val other = CountDownLatch(1)
        queue.submit(otherAccount, "first", {}) {
            other.countDown()
            return@submit {}
        }

        assertTrue(other.await(5, TimeUnit.SECONDS), "accounts run independently")
        assertEquals(listOf("first", "second"), queue.keys(account))
        release.countDown()
        awaitIdle()
        assertEquals(listOf("first", "second"), ran.toList())
    }

    @Test
    fun `a job that throws leaves the queue and the next one runs`() {
        queue.submit(account, "broken", {}) { error("boom") }
        submit("next")

        awaitIdle()
        assertEquals(listOf("next"), ran.toList())
    }

    @Test
    fun `nothing is queued when recording the start fails`() {
        assertFailsWith<IllegalStateException> { queue.submit(account, "job", { error("no database") }) { {} } }

        assertEquals(emptyList(), queue.keys(account))
    }

    @Test
    fun `a read is repeated when a job is submitted while it runs`() {
        var reads = 0
        val release = CountDownLatch(1)

        val seen =
            queue.read(account) { keys ->
                if (reads++ == 0) submit("late", release)
                keys
            }

        assertEquals(listOf("late"), seen)
        assertEquals(2, reads)
        release.countDown()
    }

    @Test
    fun `work that finds no permit in time is not run`() {
        var worked = false
        permits.withPermitOrFallback(
            onPermitAcquired = { assertFalse(queue.withPermit { worked = true }) },
            onCapacityExceeded = { error("the permit should be free") },
        )

        assertFalse(worked)
        assertTrue(queue.withPermit { worked = true })
        assertTrue(worked)
    }

    @Test
    fun `jobs together leave one engine permit for interactive work`() {
        val shared = SimilarityConcurrencyManager(2)
        val jobs = AccountAnalysisQueue(shared, mock<EntityManager>(), capacityWaitMs = 50)

        assertTrue(
            jobs.withPermit {
                var second = true
                val other = thread { second = jobs.withPermit {} }
                other.join()
                assertFalse(second, "a second job must wait its turn")
                assertTrue(shared.hasFreePermit(), "one permit stays free")
            },
        )
        jobs.shutdown()
    }

    private fun submit(
        key: String,
        release: CountDownLatch? = null,
    ) = queue.submit(account, key, {}) {
        release?.await(5, TimeUnit.SECONDS)
        ran.add(key)
        return@submit {}
    }

    private fun awaitIdle() {
        val deadline = System.currentTimeMillis() + 5_000
        while (queue.keys(account).isNotEmpty()) {
            check(System.currentTimeMillis() < deadline) { "queue never drained" }
            Thread.sleep(10)
        }
    }
}
