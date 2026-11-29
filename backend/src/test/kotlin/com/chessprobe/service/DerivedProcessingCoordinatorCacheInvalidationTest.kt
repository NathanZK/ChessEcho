package com.chessprobe.service

import com.chessprobe.domain.ChessAccount
import com.chessprobe.domain.Game
import com.chessprobe.service.similarity.PositionSimilarityCache
import com.chessprobe.similarity.PositionInvertedIndex
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Test
import org.mockito.kotlin.any
import org.mockito.kotlin.mock
import org.mockito.kotlin.whenever
import org.springframework.transaction.PlatformTransactionManager
import org.springframework.transaction.support.SimpleTransactionStatus
import org.springframework.transaction.support.TransactionSynchronizationManager
import org.springframework.transaction.support.TransactionTemplate
import java.util.UUID
import kotlin.test.assertNotSame
import kotlin.test.assertSame

/** #863: inside an outer transaction, similarity caches are dropped only after that transaction commits. */
class DerivedProcessingCoordinatorCacheInvalidationTest {
    private val account = ChessAccount(platform = "CHESS_COM", username = "cache-owner")
    private val cache = PositionSimilarityCache()
    private val gameParserService = mock<GameParserService>()

    @AfterEach
    fun clearSynchronization() {
        if (TransactionSynchronizationManager.isSynchronizationActive()) TransactionSynchronizationManager.clearSynchronization()
    }

    @Test
    fun `cache invalidation waits for the surrounding transaction to commit`() {
        val game = Game(chessAccount = account, platformGameId = "g1", pgn = "1. e4")
        whenever(gameParserService.parseAndSavePositions(any())).thenReturn(setOf(UUID.randomUUID()))
        val cached = cache.getOrBuild(account.id) { PositionInvertedIndex() }
        TransactionSynchronizationManager.initSynchronization()

        coordinator().processDerivedGames(account, null, listOf(game), null)

        assertSame(cached, cache.getOrBuild(account.id) { PositionInvertedIndex() }, "must not invalidate before commit")
        TransactionSynchronizationManager.getSynchronizations().forEach { it.afterCommit() }
        assertNotSame(cached, cache.getOrBuild(account.id) { PositionInvertedIndex() }, "must invalidate after commit")
    }

    private fun coordinator(): DerivedProcessingCoordinator {
        val transactionManager = mock<PlatformTransactionManager>()
        whenever(transactionManager.getTransaction(any())).thenReturn(SimpleTransactionStatus())
        return DerivedProcessingCoordinator(
            archiveDerivedProcessingRepository = mock(),
            gameRepository = mock(),
            gameParserService = gameParserService,
            puzzleSchedulingEventDispatcher = mock(),
            userPositionStatsBatchService = mock(),
            transactionTemplate = TransactionTemplate(transactionManager),
            dataSource = mock(),
            positionSimilarityCache = cache,
        )
    }
}
