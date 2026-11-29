package com.chessprobe.integration.service

import com.chessprobe.AbstractIntegrationTest
import com.chessprobe.domain.AsyncJob
import com.chessprobe.domain.ChessAccount
import com.chessprobe.domain.Platform
import com.chessprobe.domain.PlayerColor
import com.chessprobe.domain.TimeControl
import com.chessprobe.dto.ImportGamesRequest
import com.chessprobe.service.AnalysisNotTriggerableException
import com.chessprobe.service.AnalysisTriggerService
import com.chessprobe.service.ChessComClient
import com.chessprobe.service.EngineAnalysisService
import com.chessprobe.service.GameImportService
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.assertThrows
import org.mockito.kotlin.after
import org.mockito.kotlin.any
import org.mockito.kotlin.doAnswer
import org.mockito.kotlin.never
import org.mockito.kotlin.verify
import org.mockito.kotlin.whenever
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.test.context.SpringBootTest
import org.springframework.boot.test.mock.mockito.MockBean
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/** #863: a live analysis renews its claim so it cannot be claimed twice; a dead one stays reclaimable. */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
class AnalysisClaimRenewalIntegrationTest : AbstractIntegrationTest() {
    @Autowired
    private lateinit var gameImportService: GameImportService

    @Autowired
    private lateinit var analysisTriggerService: AnalysisTriggerService

    @MockBean
    private lateinit var chessComClient: ChessComClient

    @MockBean
    private lateinit var engineAnalysisService: EngineAnalysisService

    private val accountsToClean = mutableListOf<ChessAccount>()

    @AfterEach
    fun tearDown() {
        accountsToClean.forEach { account ->
            drainAsyncWorkerQuiescence(accountId = account.id)
            assertTenantQuarantined(cleanTenantData(accountId = account.id))
        }
        accountsToClean.clear()
    }

    @Test
    fun `a second trigger during a live analysis that keeps renewing its claim is rejected`() {
        val jobId = importedJob("live")
        val calls = AtomicInteger()
        val secondPositionStarted = CountDownLatch(1)
        val release = CountDownLatch(1)
        doAnswer {
            when (calls.incrementAndGet()) {
                // The first position takes longer than the stale-claim window.
                1 -> backdateClaim(jobId)
                2 -> {
                    secondPositionStarted.countDown()
                    release.await(10, TimeUnit.SECONDS)
                }
            }
            null
        }.whenever(engineAnalysisService).analyzePosition(any())

        val claimed = analysisTriggerService.claim(jobId, null)
        analysisTriggerService.runAnalysis(jobId, requireNotNull(claimed.workerToken))
        try {
            assertTrue(secondPositionStarted.await(10, TimeUnit.SECONDS), "analysis never reached a second position")
            assertThrows<AnalysisNotTriggerableException> { analysisTriggerService.claim(jobId, null) }
        } finally {
            release.countDown()
        }

        assertEquals("COMPLETED", awaitAnalysis(jobId).analysisStatus)
    }

    @Test
    fun `a dead analysis is reclaimable and its original worker can no longer run or overwrite the result`() {
        val jobId = importedJob("dead")
        val deadClaim = requireNotNull(analysisTriggerService.claim(jobId, null).workerToken)
        backdateClaim(jobId)

        val liveClaim = requireNotNull(analysisTriggerService.claim(jobId, null).workerToken)
        analysisTriggerService.runAnalysis(jobId, deadClaim)
        Thread.sleep(300)

        verify(engineAnalysisService, never()).analyzePosition(any())
        val stillClaimed = asyncJobRepository.findById(jobId).orElseThrow()
        assertEquals("ANALYZING", stillClaimed.analysisStatus)
        assertEquals(liveClaim, stillClaimed.workerToken)

        analysisTriggerService.runAnalysis(jobId, liveClaim)
        assertEquals("COMPLETED", awaitAnalysis(jobId).analysisStatus)
    }

    @Test
    fun `a worker whose claim is taken over mid-run stops and leaves the new claim untouched`() {
        val jobId = importedJob("lost")
        val newClaim = AtomicReference<UUID>()
        doAnswer {
            if (newClaim.get() == null) {
                backdateClaim(jobId)
                newClaim.set(analysisTriggerService.claim(jobId, null).workerToken)
            }
            null
        }.whenever(engineAnalysisService).analyzePosition(any())

        val original = requireNotNull(analysisTriggerService.claim(jobId, null).workerToken)
        analysisTriggerService.runAnalysis(jobId, original)

        verify(engineAnalysisService, after(1_000).times(1)).analyzePosition(any())
        val job = asyncJobRepository.findById(jobId).orElseThrow()
        assertEquals(newClaim.get(), job.workerToken, "the new claim must keep its token")
        assertEquals("ANALYZING", job.analysisStatus, "the displaced worker must not write a terminal status")
        assertEquals(emptySet(), job.failedPositionIds)
        transactionTemplate.executeWithoutResult {
            jdbcTemplate.update("UPDATE async_job SET analysis_status = 'FAILED', worker_token = NULL WHERE id = ?", jobId)
        }
    }

    private fun backdateClaim(jobId: UUID) {
        jdbcTemplate.update("UPDATE async_job SET updated_at = now() - interval '31 minutes' WHERE id = ?", jobId)
    }

    private fun importedJob(suffix: String): UUID {
        val account =
            chessAccountRepository
                .save(ChessAccount(platform = "CHESS_COM", username = "claim863_${suffix}_${UUID.randomUUID().toString().take(8)}"))
                .also { accountsToClean.add(it) }
        val archiveUrl = "https://api.chess.com/pub/player/${account.username}/games/2024/01"
        whenever(chessComClient.fetchArchiveUrls(account.username)).thenReturn(listOf(archiveUrl))
        whenever(chessComClient.fetchMonthlyGames(archiveUrl)).thenReturn((1..5).map { game(account.username, it) })
        val request =
            ImportGamesRequest(
                username = account.username,
                platform = Platform.CHESS_COM,
                timeControls = listOf(TimeControl.BLITZ),
                playerColor = PlayerColor.BOTH,
            )
        val job = gameImportService.createImportJob(request)
        gameImportService.executeImportJob(job.id)
        assertEquals("COMPLETED", awaitJob(job.id) { it.status in setOf("COMPLETED", "FAILED") }.status)
        return job.id
    }

    private fun game(
        username: String,
        sequence: Int,
    ): Map<String, Any> =
        mapOf(
            "url" to "https://www.chess.com/game/live/$username-863$sequence",
            "pgn" to "[White \"$username\"]\n[Black \"opponent$sequence\"]\n[Result \"1-0\"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 1-0",
            "time_class" to "blitz",
            "rules" to "chess",
            "end_time" to 1704067200L + sequence,
            "white" to mapOf("username" to username, "result" to "win"),
            "black" to mapOf("username" to "opponent$sequence", "result" to "resigned"),
        )

    private fun awaitAnalysis(jobId: UUID): AsyncJob = awaitJob(jobId) { it.analysisStatus in setOf("COMPLETED", "FAILED") }

    private fun awaitJob(
        jobId: UUID,
        done: (AsyncJob) -> Boolean,
    ): AsyncJob {
        repeat(100) {
            asyncJobRepository
                .findById(jobId)
                .orElse(null)
                ?.takeIf(done)
                ?.let { return it }
            Thread.sleep(100)
        }
        error("Job $jobId did not reach the expected state")
    }
}
