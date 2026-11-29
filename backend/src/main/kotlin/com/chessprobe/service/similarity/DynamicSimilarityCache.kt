package com.chessprobe.service.similarity

import com.chessprobe.similarity.DynamicInvertedIndex
import org.springframework.beans.factory.annotation.Value
import org.springframework.stereotype.Component
import java.time.Duration
import java.time.Instant
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.atomic.AtomicReference

/**
 * Bounded per-account in-memory cache of the [DynamicInvertedIndex] used for dynamic similarity.
 *
 * Thread-safe. Entries expire after [idleTtl] without access and the least recently accessed entry is
 * evicted when a new build would exceed [maxCachedAccounts]. Each account has a generation counter:
 * [invalidate] bumps it, and an index whose build started under an older generation is returned to its
 * caller but not cached. Also holds in-process timing and eviction metrics; none are persisted.
 */
@Component
class DynamicSimilarityCache(
    /**
     * Most accounts held at once, from `chess.similarity.dynamic.cache.max-accounts` (default
     * [DEFAULT_MAX_ACCOUNTS]); must be >= 1 or bean creation fails with [IllegalArgumentException].
     */
    @Value("\${chess.similarity.dynamic.cache.max-accounts:100}")
    val maxCachedAccounts: Int = DEFAULT_MAX_ACCOUNTS,
    /**
     * How long an entry may go unread before it is dropped; must be positive or bean creation fails with
     * [IllegalArgumentException]. Not bound to configuration (tests override it).
     */
    val idleTtl: Duration = Duration.ofMinutes(DEFAULT_IDLE_TTL_MINUTES),
) {
    init {
        require(maxCachedAccounts >= 1) { "maxCachedAccounts must be >= 1, but was: $maxCachedAccounts" }
        require(!idleTtl.isNegative && !idleTtl.isZero) { "idleTtl must be positive, but was: $idleTtl" }
    }

    private val generations = ConcurrentHashMap<UUID, AtomicLong>()
    private val cache = ConcurrentHashMap<UUID, CachedEntry>()
    private val locks = ConcurrentHashMap<UUID, Any>()
    private val lastBuildDurations = ConcurrentHashMap<UUID, Long>()

    private val evictionCount = AtomicLong(0L)
    private val lastColdStartMs = AtomicReference<Long?>(null)
    private val lastWarmQueryMs = AtomicReference<Long?>(null)

    /**
     * Drops the cached index for [accountId] and makes any build already in flight for it uncacheable.
     *
     * @return the account's new generation number.
     */
    fun invalidate(accountId: UUID): Long {
        val gen = generations.computeIfAbsent(accountId) { AtomicLong(0L) }
        val newGen = gen.incrementAndGet()
        cache.remove(accountId)
        return newGen
    }

    /**
     * Returns the cached index for [accountId] and refreshes its idle timer, or `null` when absent, stale
     * after [invalidate], or idle longer than [idleTtl] (the last two are removed; only the idle case counts
     * as an eviction). Never builds.
     */
    fun get(accountId: UUID): DynamicInvertedIndex? {
        val gen = generations[accountId]?.get() ?: 0L
        val entry = cache[accountId] ?: return null
        if (entry.generation != gen) {
            cache.remove(accountId)
            return null
        }
        val now = Instant.now()
        if (Duration.between(entry.lastAccessedAt, now) > idleTtl) {
            cache.remove(accountId)
            evictionCount.incrementAndGet()
            return null
        }
        entry.lastAccessedAt = now
        return entry.index
    }

    /**
     * Returns the live cached index for [accountId], or runs [builder] and caches its result.
     *
     * Builds for the same account are serialized, so concurrent callers share one build; different accounts
     * build in parallel. Caching a new entry first evicts idle and over-capacity entries. A build that overlaps
     * [invalidate] is returned but not cached. Exceptions from [builder] propagate and nothing is cached (the
     * `catch` fallback to a same-generation entry cannot fire, because [get] already returned or removed it).
     */
    fun getOrBuild(
        accountId: UUID,
        builder: () -> DynamicInvertedIndex,
    ): DynamicInvertedIndex {
        val existing = get(accountId)
        if (existing != null) {
            return existing
        }

        val lock = locks.computeIfAbsent(accountId) { Any() }
        synchronized(lock) {
            val recheck = get(accountId)
            if (recheck != null) {
                return recheck
            }

            val gen = generations.computeIfAbsent(accountId) { AtomicLong(0L) }
            val startGen = gen.get()
            val prevEntry = cache[accountId]

            val startNs = System.nanoTime()
            val newIndex =
                try {
                    builder()
                } catch (e: Exception) {
                    if (prevEntry != null && prevEntry.generation == startGen) {
                        return prevEntry.index
                    }
                    throw e
                }
            val buildDurationMs = (System.nanoTime() - startNs) / 1_000_000

            if (gen.get() == startGen) {
                evictExpiredAndOverCapacity()
                val newEntry =
                    CachedEntry(
                        generation = startGen,
                        index = newIndex,
                        lastAccessedAt = Instant.now(),
                        buildDurationMs = buildDurationMs,
                    )
                cache[accountId] = newEntry
                lastBuildDurations[accountId] = buildDurationMs
            }
            return newIndex
        }
    }

    private fun evictExpiredAndOverCapacity() {
        val now = Instant.now()
        val iter = cache.entries.iterator()
        while (iter.hasNext()) {
            val entry = iter.next().value
            if (Duration.between(entry.lastAccessedAt, now) > idleTtl) {
                iter.remove()
                evictionCount.incrementAndGet()
            }
        }
        while (cache.size >= maxCachedAccounts) {
            val oldest = cache.entries.minByOrNull { it.value.lastAccessedAt } ?: break
            cache.remove(oldest.key)
            evictionCount.incrementAndGet()
        }
    }

    /**
     * Number of accounts currently cached, after removing (and counting as evictions) idle-expired entries.
     */
    fun activeCachedAccountCount(): Int {
        val now = Instant.now()
        val iter = cache.entries.iterator()
        while (iter.hasNext()) {
            val entry = iter.next().value
            if (Duration.between(entry.lastAccessedAt, now) > idleTtl) {
                iter.remove()
                evictionCount.incrementAndGet()
            }
        }
        return cache.size
    }

    /** Idle-expiry and capacity evictions since startup; [invalidate] removals are not counted. */
    fun totalEvictionCount(): Long = evictionCount.get()

    /**
     * Estimated heap size of all cached indexes, in bytes, summed from each index's estimate taken when it
     * was cached.
     */
    fun totalHeapFootprintBytes(): Long = cache.values.sumOf { it.estimatedHeapBytes }

    /**
     * Wall-clock milliseconds of the last cached build for [accountId], or `null` if none was cached since
     * startup. Kept after eviction or [invalidate].
     */
    fun lastBuildDurationMs(accountId: UUID): Long? = lastBuildDurations[accountId]

    /** Stores [durationMs] (milliseconds) as the latest cold-start query time, replacing the previous value. */
    fun recordColdStartDurationMs(durationMs: Long) {
        lastColdStartMs.set(durationMs)
    }

    /** Stores [durationMs] (milliseconds) as the latest warm-query time, replacing the previous value. */
    fun recordWarmQueryDurationMs(durationMs: Long) {
        lastWarmQueryMs.set(durationMs)
    }

    /** Latest value passed to [recordColdStartDurationMs], in milliseconds, or `null` if none was recorded. */
    fun lastColdStartDurationMs(): Long? = lastColdStartMs.get()

    /** Latest value passed to [recordWarmQueryDurationMs], in milliseconds, or `null` if none was recorded. */
    fun lastWarmQueryDurationMs(): Long? = lastWarmQueryMs.get()

    private data class CachedEntry(
        val generation: Long,
        val index: DynamicInvertedIndex,
        val createdAt: Instant = Instant.now(),
        @Volatile var lastAccessedAt: Instant = Instant.now(),
        val buildDurationMs: Long = 0L,
        val estimatedHeapBytes: Long = index.estimatedHeapFootprintBytes(),
    )

    /** Defaults for the capacity and idle-TTL constructor parameters. */
    companion object {
        /** Default for [maxCachedAccounts], matching the `max-accounts` property default. */
        const val DEFAULT_MAX_ACCOUNTS = 100

        /** Default [idleTtl], in minutes. */
        const val DEFAULT_IDLE_TTL_MINUTES = 30L
    }
}
