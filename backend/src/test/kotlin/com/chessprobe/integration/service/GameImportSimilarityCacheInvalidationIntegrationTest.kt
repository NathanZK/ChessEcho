package com.chessprobe.integration.service

import com.chessprobe.service.similarity.DynamicSimilarityCache
import com.chessprobe.service.similarity.PositionSimilarityCache
import com.chessprobe.similarity.DynamicInvertedIndex
import com.chessprobe.similarity.PositionInvertedIndex
import org.junit.jupiter.api.Test
import org.springframework.beans.factory.annotation.Autowired
import kotlin.test.assertEquals
import kotlin.test.assertNotSame

/** #863: a real import must drop the account's cached similarity indexes once its derived data is committed. */
class GameImportSimilarityCacheInvalidationIntegrationTest : GameImportServiceBaseIntegrationTest() {
    @Autowired
    private lateinit var positionSimilarityCache: PositionSimilarityCache

    @Autowired
    private lateinit var dynamicSimilarityCache: DynamicSimilarityCache

    @Test
    fun `similarity indexes cached before an import are rebuilt after it`() {
        val job = gameImportService.createImportJob(importRequest("cache-invalidation"))
        val accountId = requireNotNull(job.chessAccount).id
        val staticBeforeImport = positionSimilarityCache.getOrBuild(accountId) { PositionInvertedIndex() }
        val dynamicBeforeImport = dynamicSimilarityCache.getOrBuild(accountId) { DynamicInvertedIndex() }

        gameImportService.executeImportJob(job.id)
        assertEquals("COMPLETED", awaitTerminalJob(job.id).status)

        assertNotSame(
            staticBeforeImport,
            positionSimilarityCache.getOrBuild(accountId) { PositionInvertedIndex() },
            "a static similarity query after the import must not be served the pre-import index",
        )
        assertNotSame(
            dynamicBeforeImport,
            dynamicSimilarityCache.getOrBuild(accountId) { DynamicInvertedIndex() },
            "a dynamic similarity query after the import must not be served the pre-import index",
        )
    }
}
