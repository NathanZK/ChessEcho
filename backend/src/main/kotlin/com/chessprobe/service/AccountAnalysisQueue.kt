package com.chessprobe.service

import com.chessprobe.service.similarity.SimilarityConcurrencyManager
import jakarta.annotation.PreDestroy
import jakarta.persistence.EntityManager
import org.slf4j.LoggerFactory
import org.springframework.beans.factory.annotation.Value
import org.springframework.stereotype.Component
import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.Semaphore
import java.util.concurrent.TimeUnit

/**
 * Runs engine analysis jobs one at a time per account, in submission order; accounts run independently (#897, #889).
 *
 * Jobs live in memory only, so a restart leaves nothing running or waiting. shortcut: assumes a single backend
 * instance (as recurring discovery does); a second instance needs a shared, leased queue.
 *
 * [withPermit] waits `chessprobe.analysis.capacity-wait-ms` for engine capacity before giving up. Jobs of all accounts
 * take turns on one permit fewer than the pool holds (at least one), so interactive searches are not starved.
 * shortcut: one lock for every account's queue; split it per account if starts get slow enough to delay other reads.
 */
@Component
class AccountAnalysisQueue(
    private val permits: SimilarityConcurrencyManager,
    private val entityManager: EntityManager,
    @Value("\${chessprobe.analysis.capacity-wait-ms:60000}")
    private val capacityWaitMs: Long = DEFAULT_CAPACITY_WAIT_MS,
) {
    private class Job(
        val key: String,
        val run: () -> (() -> Unit),
    )

    private val log = LoggerFactory.getLogger(javaClass)

    // Fair, so a waiting job gets the next turn instead of the one that just finished a position taking it back.
    private val jobSlots = Semaphore(maxOf(1, permits.size - 1), true)
    private val queues = HashMap<UUID, ArrayDeque<Job>>()
    private val versions = HashMap<UUID, Long>()
    private val executor =
        Executors.newCachedThreadPool { runnable -> Thread(runnable, "account-analysis").apply { isDaemon = true } }

    /** Keys of account [accountId]'s jobs, the running one first; empty when it has none. */
    @Synchronized
    fun keys(accountId: UUID): List<String> = queues[accountId]?.map { it.key }.orEmpty()

    /** Runs [block] while no job can be submitted or finished, so a check and the submit it leads to are one step. */
    @Synchronized
    fun <T> locked(block: () -> T): T = block()

    /**
     * Queues a job under [key] unless one is already queued, which the caller then shares.
     *
     * [onAccept] runs before the job becomes visible, atomically with it; if it throws, nothing is queued. [run] does
     * the work on a background thread and returns the step that records the outcome; that step runs before the job
     * leaves the queue. A job that throws leaves the queue without it.
     */
    @Synchronized
    fun submit(
        accountId: UUID,
        key: String,
        onAccept: () -> Unit,
        run: () -> (() -> Unit),
    ) {
        if (key in keys(accountId)) return
        onAccept()
        val queue = queues.getOrPut(accountId) { ArrayDeque() }
        queue.add(Job(key, run))
        changed(accountId)
        if (queue.size == 1) executor.execute { drain(accountId) }
    }

    /**
     * Returns [block] applied to the account's queued keys, repeating it until no job was submitted or finished while
     * it ran, so what it reads from the database agrees with those keys. [block] must be free of side effects.
     *
     * Detaches every entity first: a request keeps one persistence context (open-in-view), which would otherwise
     * answer from rows cached before the job changed them. Entities loaded earlier stay readable but unmanaged.
     */
    fun <T> read(
        accountId: UUID,
        block: (List<String>) -> T,
    ): T {
        while (true) {
            val (version, keys) = snapshot(accountId)
            entityManager.clear()
            val result = block(keys)
            if (snapshot(accountId).first == version) return result
        }
    }

    /** True when an engine permit is free now. */
    fun hasCapacity(): Boolean = permits.hasFreePermit()

    /** Runs [work] under an engine permit, waiting its turn; returns false, without running it, if none came. */
    fun withPermit(work: () -> Unit): Boolean {
        val deadline = System.nanoTime() + capacityWaitMs * NANOS_PER_MS
        if (!jobSlots.tryAcquire(capacityWaitMs, TimeUnit.MILLISECONDS)) return false
        try {
            while (true) {
                val ran =
                    permits.withPermitOrFallback(
                        onPermitAcquired = {
                            work()
                            true
                        },
                        onCapacityExceeded = { false },
                    )
                if (ran) return true
                if (System.nanoTime() >= deadline) return false
                Thread.sleep(PERMIT_RETRY_MS)
            }
        } finally {
            jobSlots.release()
        }
    }

    /** Stops the worker threads; interrupted jobs are reported as stopped after the restart. */
    @PreDestroy
    fun shutdown() {
        executor.shutdownNow()
    }

    @Synchronized
    private fun snapshot(accountId: UUID): Pair<Long, List<String>> = (versions[accountId] ?: 0L) to keys(accountId)

    private fun changed(accountId: UUID) {
        versions.merge(accountId, 1L, Long::plus)
    }

    private fun drain(accountId: UUID) {
        var next = synchronized(this) { queues[accountId]?.firstOrNull() }
        while (next != null) {
            val job = next
            val record =
                runCatching { job.run() }
                    .onFailure { log.error("Analysis job {} of account {} failed", job.key, accountId, it) }
                    .getOrDefault {}
            next = finish(accountId, record)
        }
    }

    // The outcome is written outside the lock: it needs a database connection, and requests waiting on the lock may
    // hold every one of them. It is written before the job leaves, so no reader sees a gone job with a stale record.
    private fun finish(
        accountId: UUID,
        record: () -> Unit,
    ): Job? {
        runCatching(record).onFailure { log.error("Could not record the analysis outcome of account {}", accountId, it) }
        return synchronized(this) {
            val queue = queues.getValue(accountId)
            queue.removeFirst()
            changed(accountId)
            if (queue.isEmpty()) queues.remove(accountId)
            queue.firstOrNull()
        }
    }

    private companion object {
        const val DEFAULT_CAPACITY_WAIT_MS = 60_000L
        const val PERMIT_RETRY_MS = 200L
        const val NANOS_PER_MS = 1_000_000L
    }
}
