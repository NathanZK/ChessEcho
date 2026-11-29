package com.chessprobe.service.similarity

import com.chessprobe.similarity.PositionInvertedIndex
import org.springframework.stereotype.Component
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicLong

/**
 * Per-account in-memory cache of the static [PositionInvertedIndex], kept for the life of the process.
 *
 * Thread-safe. Each account has a generation counter: [invalidate] bumps it, and an index built while a
 * newer generation was started is returned to its caller but not cached. Entries are never evicted
 * except by [invalidate].
 */
@Component
class PositionSimilarityCache {
    private val generations = ConcurrentHashMap<UUID, AtomicLong>()
    private val cache = ConcurrentHashMap<UUID, CachedEntry>()
    private val locks = ConcurrentHashMap<UUID, Any>()

    /**
     * Drops the cached index for [accountId] and makes any build already in flight for it uncacheable.
     * Call after the account's positions change.
     */
    fun invalidate(accountId: UUID) {
        val gen = generations.computeIfAbsent(accountId) { AtomicLong(0L) }
        gen.incrementAndGet()
        cache.remove(accountId)
    }

    /**
     * Returns the cached index for [accountId], or runs [builder] and caches its result.
     *
     * Builds for the same account are serialized, so concurrent callers share one build; different
     * accounts build in parallel. A build that overlaps [invalidate] is returned but not cached. Exceptions
     * from [builder] propagate and nothing is cached (the `catch` fallback to a same-generation entry cannot
     * fire, because the locked recheck already returned it).
     */
    fun getOrBuild(
        accountId: UUID,
        builder: () -> PositionInvertedIndex,
    ): PositionInvertedIndex {
        val gen = generations.computeIfAbsent(accountId) { AtomicLong(0L) }
        val currentGen = gen.get()
        val cached = cache[accountId]
        if (cached != null && cached.generation == currentGen) {
            return cached.index
        }

        val lock = locks.computeIfAbsent(accountId) { Any() }
        synchronized(lock) {
            val lockedGen = gen.get()
            val recheck = cache[accountId]
            if (recheck != null && recheck.generation == lockedGen) {
                return recheck.index
            }

            val startGen = lockedGen
            val newIndex =
                try {
                    builder()
                } catch (e: Exception) {
                    if (recheck != null && recheck.generation == lockedGen) {
                        return recheck.index
                    }
                    throw e
                }

            if (gen.get() == startGen) {
                cache[accountId] = CachedEntry(startGen, newIndex)
            }
            return newIndex
        }
    }

    private data class CachedEntry(
        val generation: Long,
        val index: PositionInvertedIndex,
    )
}
