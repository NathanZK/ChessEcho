package com.chessprobe.integration.service

import com.chessprobe.domain.AppUser
import com.chessprobe.domain.ArchiveDerivedStatus
import com.chessprobe.domain.ChessAccount
import com.chessprobe.domain.EngineAnalysis
import com.chessprobe.domain.MoveEvaluation
import com.chessprobe.domain.Platform
import com.chessprobe.domain.PlayerColor
import com.chessprobe.domain.TimeControl
import com.chessprobe.domain.UserPositionWeakness
import com.chessprobe.dto.AccountAssociationRequest
import com.chessprobe.dto.ImportGamesRequest
import com.chessprobe.repository.AppUserRepository
import com.chessprobe.repository.ArchiveDerivedProcessingRepository
import com.chessprobe.repository.AsyncJobRepository
import com.chessprobe.repository.ChessAccountRepository
import com.chessprobe.repository.EngineAnalysisRepository
import com.chessprobe.repository.GameRepository
import com.chessprobe.repository.ImportedArchiveRepository
import com.chessprobe.repository.PositionOccurrenceRepository
import com.chessprobe.repository.PositionRepository
import com.chessprobe.repository.PuzzleSchedulingEventRepository
import com.chessprobe.repository.UserPositionStatsRepository
import com.chessprobe.repository.UserPositionWeaknessRepository
import com.chessprobe.service.AccountOwnershipService
import com.chessprobe.service.AnalysisOutcome
import com.chessprobe.service.AnalysisTriggerService
import com.chessprobe.service.ChessComClient
import com.chessprobe.service.EngineAnalysisOrchestrator
import com.chessprobe.service.GameImportService
import com.chessprobe.service.auth.AuthenticatedPrincipal
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test
import org.mockito.kotlin.any
import org.mockito.kotlin.anyOrNull
import org.mockito.kotlin.argumentCaptor
import org.mockito.kotlin.whenever
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.test.context.SpringBootTest
import org.springframework.boot.test.mock.mockito.MockBean
import org.springframework.test.context.ActiveProfiles
import java.time.Duration
import java.time.Instant
import java.util.UUID
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/**
 * Issue #457 T8 — import attribution.
 *
 * An `AsyncJob` is a durable command, not a projection of a later request. It must record the
 * `AppUser` that initiated it, and every piece of per-user state it later writes must be
 * attributed to *that* user — never to whoever happens to connect the account by the time
 * the worker finishes. See plan Sections 3.2 and 3.3.
 */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
@ActiveProfiles("test")
class GameImportServiceAttributionIntegrationTest {
    @Autowired private lateinit var gameImportService: GameImportService

    @Autowired private lateinit var analysisTriggerService: AnalysisTriggerService

    @Autowired private lateinit var ownership: AccountOwnershipService

    @Autowired private lateinit var asyncJobRepository: AsyncJobRepository

    @Autowired private lateinit var appUserRepository: AppUserRepository

    @Autowired private lateinit var chessAccountRepository: ChessAccountRepository

    @Autowired private lateinit var gameRepository: GameRepository

    @Autowired private lateinit var importedArchiveRepository: ImportedArchiveRepository

    @Autowired private lateinit var archiveDerivedProcessingRepository: ArchiveDerivedProcessingRepository

    @Autowired private lateinit var positionRepository: PositionRepository

    @Autowired private lateinit var positionOccurrenceRepository: PositionOccurrenceRepository

    @Autowired private lateinit var userPositionStatsRepository: UserPositionStatsRepository

    @Autowired private lateinit var userPositionWeaknessRepository: UserPositionWeaknessRepository

    @Autowired private lateinit var engineAnalysisRepository: EngineAnalysisRepository

    @Autowired private lateinit var puzzleSchedulingEventRepository: PuzzleSchedulingEventRepository

    @MockBean private lateinit var chessComClient: ChessComClient

    @MockBean private lateinit var engineAnalysisOrchestrator: EngineAnalysisOrchestrator

    private lateinit var userA: AppUser
    private lateinit var userB: AppUser

    @BeforeEach
    fun setup() {
        userA = appUserRepository.save(AppUser())
        userB = appUserRepository.save(AppUser())

        whenever(chessComClient.playerExists(any())).thenReturn(true)
        whenever(chessComClient.fetchArchiveUrls(any())).thenAnswer { invocation ->
            listOf("https://api.chess.com/pub/player/${invocation.getArgument<String>(0)}/games/2024/01")
        }
        whenever(chessComClient.fetchMonthlyGames(any())).thenAnswer { invocation ->
            if (invocation.getArgument<String>(0).endsWith("/2024/01")) monthlyGames() else null
        }
    }

    @AfterEach
    fun tearDown() {
        puzzleSchedulingEventRepository.deleteAll()
        engineAnalysisRepository.deleteAll()
        userPositionWeaknessRepository.deleteAll()
        userPositionStatsRepository.deleteAll()
        positionOccurrenceRepository.deleteAll()
        positionRepository.deleteAll()
        gameRepository.deleteAll()
        archiveDerivedProcessingRepository.deleteAll()
        importedArchiveRepository.deleteAll()
        asyncJobRepository.deleteAll()
        chessAccountRepository.deleteAll()
        appUserRepository.deleteAll()
    }

    @Test
    fun `an authenticated import job records the initiating user`() {
        val account = connectedAccount(userA)
        val job =
            gameImportService.createImportJob(
                importRequest(account.id),
                AuthenticatedPrincipal(userA.id, false),
            )

        assertEquals(userA.id, assertNotNull(asyncJobRepository.findById(job.id).orElse(null)).appUser?.id)
    }

    @Test
    fun `a guest import job records no initiating user`() {
        val job = gameImportService.createImportJob(importRequest())

        assertNull(assertNotNull(asyncJobRepository.findById(job.id).orElse(null)).appUser)
    }

    @Test
    fun `scheduling events emitted by a job are attributed to the job's initiating user`() {
        val job = runImport(AuthenticatedPrincipal(userA.id, false))

        assertEquals("COMPLETED", awaitTerminal(job.id).status)
        val events = puzzleSchedulingEventRepository.findAll()
        assertTrue(events.isNotEmpty(), "the seeded weakness must produce source-linked events")
        assertEquals(
            setOf(userA.id),
            events.map { it.appUser?.id }.toSet(),
            "every event the job wrote belongs to the user who started it",
        )
    }

    @Test
    fun `scheduling events follow the initiating user even after the account is reconnected to someone else`() {
        // User A connects the account when the job is created, then disconnects and B connects before
        // the worker runs. Deriving attribution from the current connection at emit time would hand
        // A's in-flight work to B; the job's own stored user must win.
        val account = connectedAccount(userA)
        val principal = AuthenticatedPrincipal(userA.id, false)
        val seedJob = gameImportService.createImportJob(importRequest(account.id), principal)
        gameImportService.executeImportJob(seedJob.id)
        awaitTerminal(seedJob.id)
        seedWeaknessesForOccurrences(account)
        reopenDerivedProcessing(account)

        val job = gameImportService.createImportJob(importRequest(account.id), principal)
        ownership.disconnect(account.id, principal)
        reconnectTo(account, userB)
        gameImportService.executeImportJob(job.id)

        assertEquals("COMPLETED", awaitTerminal(job.id).status)
        val events = puzzleSchedulingEventRepository.findAll()
        assertTrue(events.isNotEmpty(), "the seeded weakness must produce source-linked events")
        assertEquals(
            setOf(userA.id),
            events.map { it.appUser?.id }.toSet(),
            "attribution must come from the job, not from the account's current connection pointer",
        )
    }

    @Test
    fun `a guest job emits unattributed scheduling events`() {
        val job = runImport(null)

        assertEquals("COMPLETED", awaitTerminal(job.id).status)
        val events = puzzleSchedulingEventRepository.findAll()
        assertTrue(events.isNotEmpty())
        assertEquals(setOf<UUID?>(null), events.map { it.appUser?.id }.toSet())
    }

    @Test
    fun `executeImportJob records progress counters and triggered analysis forwards the account position IDs`() {
        val account = connectedAccount(userA)
        val job = gameImportService.createImportJob(importRequest(account.id), AuthenticatedPrincipal(userA.id, false))

        val positionsCaptor = argumentCaptor<Set<UUID>>()
        var intermediateStatus: String? = null
        var intermediateAnalysisStatus: String? = null
        var intermediateImported = -1
        var intermediateProcessed = -1
        var intermediateEligible = -1

        whenever(engineAnalysisOrchestrator.analyzeAffectedPositions(positionsCaptor.capture(), anyOrNull(), any())).thenAnswer {
            val inFlight = asyncJobRepository.findById(job.id).orElseThrow()
            intermediateStatus = inFlight.status
            intermediateAnalysisStatus = inFlight.analysisStatus
            intermediateImported = inFlight.gamesImported
            intermediateProcessed = inFlight.gamesProcessed
            intermediateEligible = inFlight.eligibleGamesSelected
            AnalysisOutcome()
        }

        gameImportService.executeImportJob(job.id)
        assertEquals("NOT_STARTED", awaitTerminal(job.id).analysisStatus, "Import must not start engine analysis (#803)")
        val finalJob = triggerAndAwaitAnalysis(job.id)

        assertEquals("COMPLETED", intermediateStatus)
        assertEquals("ANALYZING", intermediateAnalysisStatus)
        assertEquals(1, intermediateImported)
        assertEquals(1, intermediateProcessed)
        assertEquals(1, intermediateEligible)

        assertEquals("COMPLETED", finalJob.status)
        assertEquals("COMPLETED", finalJob.analysisStatus)
        assertEquals(1, finalJob.gamesImported)
        assertEquals(0, finalJob.gamesSkipped)
        assertEquals(1, finalJob.gamesProcessed)
        assertEquals(1, finalJob.eligibleGamesSelected)

        val forwardedPositions = positionsCaptor.firstValue
        assertTrue(forwardedPositions.isNotEmpty(), "Parser-derived positions must be forwarded to orchestrator")
        val savedPositions = positionRepository.findAll()
        assertEquals(savedPositions.map { it.id }.toSet(), forwardedPositions)
    }

    @Test
    fun `executeImportJob triggered analysis is FAILED when position analysis fails`() {
        val account = connectedAccount(userA)
        val job = gameImportService.createImportJob(importRequest(account.id), AuthenticatedPrincipal(userA.id, false))
        whenever(engineAnalysisOrchestrator.analyzeAffectedPositions(any(), anyOrNull(), any())).thenReturn(
            AnalysisOutcome(failedPositionIds = setOf(UUID.randomUUID())),
        )

        gameImportService.executeImportJob(job.id)
        awaitTerminal(job.id)
        val terminalJob = triggerAndAwaitAnalysis(job.id)
        assertEquals("COMPLETED", terminalJob.status)
        assertEquals("FAILED", terminalJob.analysisStatus)
    }

    @Test
    fun `executeImportJob triggered analysis is FAILED when orchestrator throws an exception`() {
        val account = connectedAccount(userA)
        val job = gameImportService.createImportJob(importRequest(account.id), AuthenticatedPrincipal(userA.id, false))
        whenever(engineAnalysisOrchestrator.analyzeAffectedPositions(any(), anyOrNull(), any())).thenThrow(
            RuntimeException("Engine failure"),
        )

        gameImportService.executeImportJob(job.id)
        awaitTerminal(job.id)
        val terminalJob = triggerAndAwaitAnalysis(job.id)
        assertEquals("COMPLETED", terminalJob.status)
        assertEquals("FAILED", terminalJob.analysisStatus)
    }

    @Test
    fun `executeImportJob records skipped games on repeated archive import`() {
        val account = connectedAccount(userA)
        val principal = AuthenticatedPrincipal(userA.id, false)
        val firstJob = gameImportService.createImportJob(importRequest(account.id), principal)
        gameImportService.executeImportJob(firstJob.id)
        awaitTerminal(firstJob.id)

        val secondJob = gameImportService.createImportJob(importRequest(account.id), principal)
        gameImportService.executeImportJob(secondJob.id)
        val finalJob = awaitTerminal(secondJob.id)

        assertEquals("COMPLETED", finalJob.status)
        assertEquals(0, finalJob.gamesImported)
        assertTrue(finalJob.gamesSkipped > 0, "Repeated archive import must increment gamesSkipped")
        assertTrue(finalJob.gamesProcessed > 0, "Repeated archive import must increment gamesProcessed")
    }

    /**
     * Runs a first import to materialise occurrences, seeds the weakness/analysis rows that
     * `emitSchedulingEvents` requires, then re-runs so events are actually emitted.
     */
    private fun runImport(principal: AuthenticatedPrincipal?): com.chessprobe.domain.AsyncJob {
        val account = principal?.let { connectedAccount(userA) }

        fun create() =
            if (principal == null) {
                gameImportService.createImportJob(importRequest())
            } else {
                gameImportService.createImportJob(importRequest(account!!.id), principal)
            }

        val first = create()
        gameImportService.executeImportJob(first.id)
        awaitTerminal(first.id)
        val resolved =
            account
                ?: assertNotNull(chessAccountRepository.findByPlatformAndUsernameIgnoreCase("CHESS_COM", "hikaru"))
        seedWeaknessesForOccurrences(resolved)
        reopenDerivedProcessing(resolved)

        val second = create()
        gameImportService.executeImportJob(second.id)
        return second
    }

    /**
     * Returns the account's derived-processing record to FAILED so the next job re-derives it.
     * Scheduling events are only emitted from derived processing, and a COMPLETED record is
     * skipped outright.
     */
    private fun reopenDerivedProcessing(account: ChessAccount) {
        importedArchiveRepository.findByChessAccount(account).forEach { archive ->
            val record = assertNotNull(archiveDerivedProcessingRepository.findByImportedArchive(archive))
            record.status = ArchiveDerivedStatus.FAILED
            record.workerToken = null
            record.leaseExpiresAt = null
            record.completedAt = null
            archiveDerivedProcessingRepository.saveAndFlush(record)
        }
    }

    private fun connectedAccount(user: AppUser): ChessAccount {
        val result = ownership.associate(AuthenticatedPrincipal(user.id, false), AccountAssociationRequest("CHESS_COM", "hikaru"))
        return chessAccountRepository.findById(result.account.id).orElseThrow()
    }

    private fun reconnectTo(
        account: ChessAccount,
        user: AppUser,
    ) {
        ownership.associate(AuthenticatedPrincipal(user.id, false), AccountAssociationRequest(account.platform, account.username))
    }

    private fun seedWeaknessesForOccurrences(account: ChessAccount) {
        positionOccurrenceRepository.findByChessAccountIdAndPlayerColor(account.id, "WHITE").forEach { occurrence ->
            if (userPositionWeaknessRepository.findByChessAccountIdAndPositionIdAndPlayerColor(
                    account.id,
                    occurrence.position.id,
                    occurrence.playerColor,
                ) == null
            ) {
                userPositionWeaknessRepository.save(
                    UserPositionWeakness(
                        chessAccount = account,
                        position = occurrence.position,
                        playerColor = occurrence.playerColor,
                        mistakeCount = 1,
                    ),
                )
            }
            if (engineAnalysisRepository.findByPositionIdWithMoveEvaluations(occurrence.position.id) != null) {
                return@forEach
            }
            val analysis =
                EngineAnalysis(
                    position = occurrence.position,
                    depth = 12,
                    baselineEvalCp = 20,
                    bestMove = occurrence.movePlayed,
                    bestMoveEvalCp = 20,
                )
            analysis.moveEvaluations.add(
                MoveEvaluation(
                    engineAnalysis = analysis,
                    move = occurrence.movePlayed,
                    evalCp = 20,
                    evalLossFromBest = 0.0,
                ),
            )
            engineAnalysisRepository.save(analysis)
        }
    }

    private fun triggerAndAwaitAnalysis(jobId: UUID): com.chessprobe.domain.AsyncJob {
        val claimed = analysisTriggerService.claim(jobId, AuthenticatedPrincipal(userA.id, false))
        analysisTriggerService.runAnalysis(jobId, requireNotNull(claimed.workerToken))
        val deadline = Instant.now().plus(Duration.ofSeconds(30))
        while (Instant.now().isBefore(deadline)) {
            val job = assertNotNull(asyncJobRepository.findById(jobId).orElse(null))
            if (job.analysisStatus == "COMPLETED" || job.analysisStatus == "FAILED") return job
            Thread.sleep(50)
        }
        throw AssertionError("analysis for job $jobId never reached a terminal status")
    }

    private fun awaitTerminal(jobId: UUID): com.chessprobe.domain.AsyncJob {
        val deadline = Instant.now().plus(Duration.ofSeconds(30))
        while (Instant.now().isBefore(deadline)) {
            val job = assertNotNull(asyncJobRepository.findById(jobId).orElse(null))
            if (job.status == "COMPLETED" || job.status == "FAILED") return job
            Thread.sleep(50)
        }
        throw AssertionError("job $jobId never reached a terminal status")
    }

    private fun importRequest(accountId: UUID? = null) =
        ImportGamesRequest(
            accountId = accountId,
            platform = Platform.CHESS_COM,
            username = "hikaru",
            timeControls = listOf(TimeControl.BLITZ),
            playerColor = PlayerColor.WHITE,
        )

    private fun monthlyGames(): List<Map<String, Any>> {
        val pgn =
            """
            [Event "Live Chess"]
            [Site "Chess.com"]
            [Date "2024.01.01"]
            [White "hikaru"]
            [Black "opponent1"]
            [Result "1-0"]

            1. e4 e5 2. Nf3 Nc6 3. Bb5 1-0
            """.trimIndent()
        return listOf(
            mapOf(
                "url" to "https://www.chess.com/game/live/10001",
                "pgn" to pgn,
                "time_class" to "blitz",
                "rules" to "chess",
                "end_time" to 1704067200L,
                "white" to mapOf("username" to "hikaru", "result" to "win"),
                "black" to mapOf("username" to "opponent1", "result" to "checkmated"),
            ),
        )
    }
}
