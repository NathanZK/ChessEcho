package com.chessprobe.service.similarity

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test
import java.util.UUID

class GameImportDynamicSimilarityInvalidationTest {
    @Test
    fun `cache invalidation advances generation counter for imported account in dynamic similarity cache`() {
        val cache = DynamicSimilarityCache()
        val accountId = UUID.randomUUID()

        var buildCount = 0
        cache.getOrBuild(accountId) {
            buildCount++
            com.chessprobe.similarity.DynamicInvertedIndex()
        }
        assertEquals(1, buildCount)

        cache.invalidate(accountId)

        cache.getOrBuild(accountId) {
            buildCount++
            com.chessprobe.similarity.DynamicInvertedIndex()
        }
        assertEquals(2, buildCount, "Generation must advance and trigger rebuild after dynamic cache invalidation")
    }
}
