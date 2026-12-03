package com.chessprobe.integration.service

import com.chessprobe.AbstractIntegrationTest
import com.chessprobe.domain.AsyncJob
import com.chessprobe.domain.ChessAccount
import com.chessprobe.domain.Platform
import com.chessprobe.domain.PlayerColor
import com.chessprobe.domain.TimeControl
import com.chessprobe.dto.ImportGamesRequest
import com.chessprobe.service.AnalysisTriggerService
import com.chessprobe.service.ChessComClient
import com.chessprobe.service.EngineAnalysisService
import com.chessprobe.service.GameImportService
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Test
import org.mockito.kotlin.any
import org.mockito.kotlin.atLeastOnce
import org.mockito.kotlin.doAnswer
import org.mockito.kotlin.times
import org.mockito.kotlin.verify
import org.mockito.kotlin.whenever
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.test.context.SpringBootTest
import org.springframework.boot.test.mock.mockito.MockBean
import java.util.UUID
import kotlin.reflect.full.memberProperties
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
class Issue417AnalysisTerminalStateIntegrationTest : AbstractIntegrationTest() {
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
        for (account in accountsToClean) {
            val accountId = account.id ?: continue
            drainAsyncWorkerQuiescence(accountId = accountId)
        }
        for (account in accountsToClean) {
            val accountId = account.id ?: continue
            val context = cleanTenantData(accountId = accountId)
            assertTenantQuarantined(context)
        }
        accountsToClean.clear()
    }

    @Test
    fun `all qualifying positions succeed and complete analysis`() {
        val account = createAccount("success")
        stubQualifyingGames(account.username)

        val terminalJob = execute(account)

        verify(engineAnalysisService, atLeastOnce()).analyzePosition(any())
        assertEquals("COMPLETED", terminalJob.status)
        assertEquals("COMPLETED", terminalJob.analysisStatus)
        assertEquals(null, terminalJob.failureReason)
    }

    @Test
    fun `a swallowed position failure leaves import complete but fails analysis`() {
        val account = createAccount("single-failure")
        stubQualifyingGames(account.username)
        val failedPositionIds = mutableSetOf<UUID>()
        var calls = 0
        doAnswer { invocation ->
            val position = invocation.getArgument<com.chessprobe.domain.Position>(0)
            calls++
            if (calls == 1) {
                failedPositionIds += position.id
                throw IllegalStateException("engine failed for ${position.id}")
            }
        }.whenever(engineAnalysisService).analyzePosition(any())

        val terminalJob = execute(account)

        assertTrue(calls > 1, "The real orchestrator must continue after a per-position failure")
        assertEquals("COMPLETED", terminalJob.status, "Import success is independent of analysis failure")
        assertEquals("FAILED", terminalJob.analysisStatus, "A swallowed per-position failure must fail analysis")
        assertEquals(null, terminalJob.failureReason)
        assertDurableFailureContract(terminalJob, failedPositionIds)
    }

    @Test
    fun `multiple swallowed failures are aggregated without stopping qualifying work`() {
        val account = createAccount("multiple-failures")
        stubQualifyingGames(account.username)
        val failedPositionIds = mutableSetOf<UUID>()
        var calls = 0
        doAnswer { invocation ->
            val position = invocation.getArgument<com.chessprobe.domain.Position>(0)
            calls++
            if (calls <= 2) {
                failedPositionIds += position.id
                throw IllegalStateException("engine failed for ${position.id}")
            }
        }.whenever(engineAnalysisService).analyzePosition(any())

        val terminalJob = execute(account)

        assertTrue(calls > 2, "Continue-on-failure must process positions after multiple failures")
        assertEquals("COMPLETED", terminalJob.status)
        assertEquals("FAILED", terminalJob.analysisStatus)
        assertDurableFailureContract(terminalJob, failedPositionIds)
    }

    @Test
    fun `zero qualifying positions complete as successful no-work`() {
        val account = createAccount("no-work")
        whenever(chessComClient.fetchArchiveUrls(account.username)).thenReturn(emptyList())

        val terminalJob = execute(account)

        verify(engineAnalysisService, times(0)).analyzePosition(any())
        assertEquals("COMPLETED", terminalJob.status)
        assertEquals("COMPLETED", terminalJob.analysisStatus)
    }

    private fun createAccount(suffix: String): ChessAccount =
        chessAccountRepository
            .save(
                ChessAccount(
                    platform = "CHESS_COM",
                    username = "issue417_${suffix}_${UUID.randomUUID().toString().take(8)}",
                ),
            ).also { accountsToClean.add(it) }

    private fun stubQualifyingGames(username: String) {
        val archiveUrl = "https://api.chess.com/pub/player/$username/games/2024/01"
        whenever(chessComClient.fetchArchiveUrls(username)).thenReturn(listOf(archiveUrl))
        whenever(chessComClient.fetchMonthlyGames(archiveUrl)).thenReturn(
            (1..5).map { sequence ->
                mapOf(
                    "url" to "https://www.chess.com/game/live/$username-417$sequence",
                    "pgn" to pgn(username, sequence),
                    "time_class" to "blitz",
                    "rules" to "chess",
                    "end_time" to 1704067200L + sequence,
                    "white" to mapOf("username" to username, "result" to "win"),
                    "black" to mapOf("username" to "opponent$sequence", "result" to "resigned"),
                )
            },
        )
    }

    private fun pgn(
        username: String,
        sequence: Int,
    ): String =
        """
        [Event "Live Chess"]
        [Site "Chess.com"]
        [Date "2024.01.0$sequence"]
        [White "$username"]
        [Black "opponent$sequence"]
        [Result "1-0"]

        1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 1-0
        """.trimIndent()

    private fun execute(account: ChessAccount): AsyncJob {
        val request =
            ImportGamesRequest(
                username = account.username,
                platform = Platform.CHESS_COM,
                timeControls = listOf(TimeControl.BLITZ),
                playerColor = PlayerColor.BOTH,
            )
        val job = gameImportService.createImportJob(request)
        gameImportService.executeImportJob(job.id, request)
        val imported = awaitJob(job.id) { it.status in setOf("COMPLETED", "FAILED") }
        assertEquals("NOT_STARTED", imported.analysisStatus, "Import must not start engine analysis (#803)")

        // #803: analysis only runs when explicitly triggered; status is observed on the same job.
        val claimed = analysisTriggerService.claim(job.id, null)
        assertEquals("ANALYZING", claimed.analysisStatus)
        analysisTriggerService.runAnalysis(job.id, requireNotNull(claimed.workerToken))
        return awaitJob(job.id) { it.analysisStatus in setOf("COMPLETED", "FAILED") }
    }

    private fun awaitJob(
        jobId: UUID,
        done: (AsyncJob) -> Boolean,
    ): AsyncJob {
        repeat(50) {
            val current = asyncJobRepository.findById(jobId).orElse(null)
            if (current != null && done(current)) {
                return assertNotNull(current)
            }
            Thread.sleep(100)
        }
        error("Job $jobId did not reach the expected state")
    }

    private fun assertDurableFailureContract(
        job: AsyncJob,
        failedPositionIds: Set<UUID>,
    ) {
        val property =
            AsyncJob::class.memberProperties.singleOrNull { it.name == "failedPositionIds" }
                ?: error(
                    "AsyncJob must durably expose failedPositionIds so a FAILED analysis identifies ${failedPositionIds.joinToString()}",
                )

        val raw =
            checkNotNull(property.getter.call(job)) {
                "AsyncJob failedPositionIds must not be null"
            }

        @Suppress("UNCHECKED_CAST")
        val persistedFailedPositionIds = raw as Set<UUID>
        assertEquals(failedPositionIds, persistedFailedPositionIds)
    }
}
