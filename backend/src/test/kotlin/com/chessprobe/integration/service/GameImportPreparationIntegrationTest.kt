package com.chessprobe.integration.service

import com.chessprobe.domain.continuation.TerminationReason
import com.chessprobe.service.FullPvAnalysisResult
import com.chessprobe.service.PvContinuationResult
import com.chessprobe.service.QuiescenceOptions
import com.chessprobe.service.StockfishService
import com.chessprobe.service.similarity.PreparationState
import com.chessprobe.service.similarity.SimilarityPreparationService
import com.github.bhlangonijr.chesslib.Board
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Test
import org.mockito.kotlin.any
import org.mockito.kotlin.anyOrNull
import org.mockito.kotlin.doAnswer
import org.mockito.kotlin.doThrow
import org.mockito.kotlin.mock
import org.mockito.kotlin.whenever
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.test.context.TestConfiguration
import org.springframework.boot.test.mock.mockito.SpyBean
import org.springframework.context.annotation.Bean
import org.springframework.context.annotation.Primary
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.test.assertEquals
import kotlin.test.assertNotEquals
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

/** #908: an import finishes without waiting for the engine, then its positions are prepared in the background. */
class GameImportPreparationIntegrationTest : GameImportServiceBaseIntegrationTest() {
    /** Engine double whose answers wait on [gate], so a test decides when preparation may make progress. */
    @TestConfiguration
    class GatedEngineConfig {
        @Bean
        @Primary
        fun gatedStockfishService(): StockfishService =
            mock {
                on { analyzeFullPv(any(), any(), any(), anyOrNull(), any()) } doAnswer { inv ->
                    gate.await(60, TimeUnit.SECONDS)
                    val move =
                        Board()
                            .apply { loadFromFen(inv.getArgument<String>(0)) }
                            .legalMoves()
                            .first()
                            .toString()
                    FullPvAnalysisResult(achievedDepth = inv.getArgument(1), moves = listOf(move))
                }
                on { resolveForcingPvContinuation(any(), any<QuiescenceOptions>()) } doAnswer { inv ->
                    val fen = inv.getArgument<String>(0)
                    PvContinuationResult(fen, fen, emptyList(), emptyList(), null, 0, false, TerminationReason.QUIET_STOP)
                }
            }
    }

    @Autowired
    private lateinit var preparation: SimilarityPreparationService

    @Autowired
    private lateinit var coordinator: com.chessprobe.service.clustering.DynamicContinuationCoordinator

    @SpyBean
    private lateinit var preparationSpy: SimilarityPreparationService

    @AfterEach
    fun openGate() = gate.countDown()

    private fun accountIdOf(jobId: UUID): UUID = assertNotNull(awaitTerminalJob(jobId).chessAccount).id

    private fun awaitProgress(
        accountId: UUID,
        until: (com.chessprobe.service.similarity.PreparationProgress) -> Boolean,
    ): com.chessprobe.service.similarity.PreparationProgress {
        val deadline = System.currentTimeMillis() + 60_000
        var progress = preparation.progress(accountId)
        while (!until(progress) && System.currentTimeMillis() < deadline) {
            TimeUnit.MILLISECONDS.sleep(100)
            progress = preparation.progress(accountId)
        }
        return progress
    }

    @Test
    fun `the import completes while the engine is blocked and preparation runs afterwards`() {
        gate = CountDownLatch(1)
        // Positions are shared across tests, so earlier imports may already have prepared these same ones.
        jdbcTemplate.update("DELETE FROM position_continuation_artifact WHERE config_hash = ?", coordinator.defaultConfigHash)

        val job = gameImportService.createImportJob(importRequest("prepare-after-import"))
        gameImportService.executeImportJob(job.id)
        val completed = awaitTerminalJob(job.id)
        assertEquals("COMPLETED", completed.status)
        val accountId = assertNotNull(completed.chessAccount).id

        val running = awaitProgress(accountId) { it.state != PreparationState.NOT_STARTED }
        assertEquals(PreparationState.RUNNING, running.state, "engine is blocked, so the rows exist but are PENDING")
        assertTrue(running.totalPositions > 0)
        assertTrue(running.preparedPositions < running.totalPositions)

        gate.countDown()
        val ready = awaitProgress(accountId) { it.state == PreparationState.READY }
        assertEquals(PreparationState.READY, ready.state)
        assertEquals(ready.totalPositions, ready.preparedPositions)
    }

    @Test
    fun `importing the same games again queues and changes nothing`() {
        gate = CountDownLatch(0)
        jdbcTemplate.update("DELETE FROM position_continuation_artifact WHERE config_hash = ?", coordinator.defaultConfigHash)
        val first = gameImportService.createImportJob(importRequest("reimport-once"))
        gameImportService.executeImportJob(first.id)
        val accountId = accountIdOf(first.id)
        awaitProgress(accountId) { it.state == PreparationState.READY && it.totalPositions > 0 }

        fun rows() =
            jdbcTemplate.queryForList(
                "SELECT id, status, updated_at FROM position_continuation_artifact WHERE config_hash = ? ORDER BY id",
                coordinator.defaultConfigHash,
            )
        val before = rows()
        assertTrue(before.isNotEmpty())

        val second = gameImportService.createImportJob(importRequest("reimport-twice"))
        gameImportService.executeImportJob(second.id)
        assertEquals("COMPLETED", awaitTerminalJob(second.id).status)
        TimeUnit.MILLISECONDS.sleep(1500)

        assertEquals(before, rows(), "no row was created, requeued or touched")
        assertEquals(0, coordinator.getQueuedPositionsCount())
    }

    @Test
    fun `a preparation failure does not fail the import`() {
        gate = CountDownLatch(0)
        doThrow(IllegalStateException("queue unavailable")).whenever(preparationSpy).prepare(any())

        val job = gameImportService.createImportJob(importRequest("prepare-failure"))
        gameImportService.executeImportJob(job.id)

        val completed = awaitTerminalJob(job.id)
        assertEquals("COMPLETED", completed.status)
        assertNotEquals("FAILED", completed.status)
    }

    private companion object {
        @Volatile
        var gate = CountDownLatch(0)
    }
}
