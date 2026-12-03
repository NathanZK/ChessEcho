package com.chessprobe.integration.service

import com.chessprobe.domain.AsyncJob
import com.chessprobe.domain.Game
import com.chessprobe.domain.Platform
import com.chessprobe.domain.PlayerColor
import com.chessprobe.domain.TimeControl
import com.chessprobe.dto.ImportGamesRequest
import com.chessprobe.repository.AsyncJobRepository
import com.chessprobe.repository.ChessAccountRepository
import com.chessprobe.repository.GameRepository
import com.chessprobe.repository.ImportedArchiveRepository
import com.chessprobe.repository.PositionOccurrenceRepository
import com.chessprobe.service.ChessComClient
import com.chessprobe.service.EngineAnalysisOrchestrator
import com.chessprobe.service.GameImportService
import com.chessprobe.service.PuzzleSchedulingEventDispatcher
import org.junit.jupiter.api.Test
import org.mockito.kotlin.any
import org.mockito.kotlin.anyOrNull
import org.mockito.kotlin.argumentCaptor
import org.mockito.kotlin.clearInvocations
import org.mockito.kotlin.times
import org.mockito.kotlin.verify
import org.mockito.kotlin.whenever
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.test.context.SpringBootTest
import org.springframework.boot.test.mock.mockito.MockBean
import org.springframework.boot.test.mock.mockito.SpyBean
import org.springframework.test.context.DynamicPropertyRegistry
import org.springframework.test.context.DynamicPropertySource
import org.testcontainers.containers.PostgreSQLContainer
import org.testcontainers.junit.jupiter.Container
import org.testcontainers.junit.jupiter.Testcontainers
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/**
 * Issue #934: an imported past month is skipped only for the time controls and colours it was fetched for.
 * Runs on PostgreSQL against the real baseline, with `ddl-auto: validate`.
 */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
@Testcontainers
class ArchiveFilterReimportPostgresIntegrationTest {
    @Autowired
    private lateinit var gameImportService: GameImportService

    @Autowired
    private lateinit var asyncJobRepository: AsyncJobRepository

    @Autowired
    private lateinit var chessAccountRepository: ChessAccountRepository

    @Autowired
    private lateinit var gameRepository: GameRepository

    @Autowired
    private lateinit var importedArchiveRepository: ImportedArchiveRepository

    @Autowired
    private lateinit var positionOccurrenceRepository: PositionOccurrenceRepository

    @MockBean
    private lateinit var chessComClient: ChessComClient

    @MockBean
    private lateinit var engineAnalysisOrchestrator: EngineAnalysisOrchestrator

    @SpyBean
    private lateinit var schedulingEvents: PuzzleSchedulingEventDispatcher

    @Test
    fun `a past month is fetched again only for filters it was not fetched for, and counts follow the job`() {
        val url = stubMonth("refilter")

        val blitz = import("refilter", listOf(TimeControl.BLITZ))
        assertCounts(blitz, imported = 2, skipped = 0, found = 2)

        clearInvocations(schedulingEvents)
        val rapid = import("refilter", listOf(TimeControl.RAPID))
        // Games that were already derived must not count as re-encountered again.
        val scheduled = argumentCaptor<List<Game>>()
        verify(schedulingEvents).emitSchedulingEvents(scheduled.capture(), anyOrNull(), any())
        assertEquals(listOf("https://www.chess.com/game/live/refilter-r1"), scheduled.firstValue.map { it.platformGameId })
        assertCounts(rapid, imported = 1, skipped = 0, found = 1)
        assertEquals(3, gamesOf("refilter").size)
        // The games added by the second import are parsed although the month was already processed.
        gamesOf("refilter").forEach { game ->
            assertTrue(occurrenceGameIds("refilter").contains(game.id), "no positions for ${game.platformGameId}")
        }

        val blitzAgain = import("refilter", listOf(TimeControl.BLITZ))
        assertCounts(blitzAgain, imported = 0, skipped = 2, found = 2)

        val blackBoth = import("refilter", listOf(TimeControl.BLITZ, TimeControl.RAPID), PlayerColor.BLACK)
        assertCounts(blackBoth, imported = 0, skipped = 1, found = 1)
        verify(chessComClient, times(2)).fetchMonthlyGames(url)
    }

    @Test
    fun `a capped month is not recorded for the filters it was capped on`() {
        val url = stubMonth("capped")

        import("capped", listOf(TimeControl.BLITZ), cap = 1)
        val account = chessAccountRepository.findByPlatformAndUsernameIgnoreCase("CHESS_COM", "capped")!!
        assertTrue(importedArchiveRepository.findByChessAccount(account).isEmpty())

        val full = import("capped", listOf(TimeControl.BLITZ))
        assertCounts(full, imported = 1, skipped = 1, found = 2)
        verify(chessComClient, times(2)).fetchMonthlyGames(url)
    }

    private fun stubMonth(username: String): String {
        val url = "https://api.chess.com/pub/player/$username/games/2024/01"
        whenever(chessComClient.playerExists(any())).thenReturn(true)
        whenever(chessComClient.fetchArchiveUrls(username)).thenReturn(listOf(url))
        whenever(chessComClient.fetchMonthlyGames(url)).thenReturn(
            listOf(
                game(username, "$username-b1", "blitz", white = true),
                game(username, "$username-b2", "blitz", white = false),
                game(username, "$username-r1", "rapid", white = true),
            ),
        )
        return url
    }

    private fun game(
        username: String,
        id: String,
        timeClass: String,
        white: Boolean,
    ): Map<String, Any> {
        val whiteName = if (white) username else "opponent"
        val blackName = if (white) "opponent" else username
        return mapOf(
            "url" to "https://www.chess.com/game/live/$id",
            "pgn" to "[Event \"Live Chess\"]\n[White \"$whiteName\"]\n[Black \"$blackName\"]\n1. e4 e5 2. Nf3 1-0",
            "time_class" to timeClass,
            "rules" to "chess",
            "end_time" to 1704067200L,
            "white" to mapOf("username" to whiteName, "result" to "win"),
            "black" to mapOf("username" to blackName, "result" to "checkmated"),
        )
    }

    private fun import(
        username: String,
        timeControls: List<TimeControl>,
        playerColor: PlayerColor = PlayerColor.BOTH,
        cap: Int? = null,
    ): AsyncJob {
        val request =
            ImportGamesRequest(
                username = username,
                platform = Platform.CHESS_COM,
                timeControls = timeControls,
                playerColor = playerColor,
                maxEligibleGames = cap,
            )
        val job = gameImportService.createImportJob(request)
        gameImportService.executeImportJob(job.id)
        repeat(100) {
            val current = asyncJobRepository.findById(job.id).orElseThrow()
            if (current.status == "COMPLETED" || current.status == "FAILED") return current
            Thread.sleep(100)
        }
        error("Import job ${job.id} did not finish")
    }

    private fun assertCounts(
        job: AsyncJob,
        imported: Int,
        skipped: Int,
        found: Int,
    ) {
        assertEquals("COMPLETED", job.status)
        assertEquals(
            Triple(imported, skipped, found),
            Triple(job.gamesImported, job.gamesSkipped, job.gamesFound),
        )
    }

    private fun gamesOf(username: String) =
        gameRepository.findAllByChessAccountOrderByPlayedAtDesc(
            chessAccountRepository.findByPlatformAndUsernameIgnoreCase("CHESS_COM", username)!!,
        )

    private fun occurrenceGameIds(username: String): Set<java.util.UUID> {
        val accountId = chessAccountRepository.findByPlatformAndUsernameIgnoreCase("CHESS_COM", username)!!.id
        return listOf("WHITE", "BLACK")
            .flatMap { positionOccurrenceRepository.findByChessAccountIdAndPlayerColor(accountId, it) }
            .map { it.game.id }
            .toSet()
    }

    companion object {
        @Container
        @JvmField
        val postgres: PostgreSQLContainer<Nothing> = PostgreSQLContainer("postgres:16-alpine")

        @DynamicPropertySource
        @JvmStatic
        fun database(registry: DynamicPropertyRegistry) {
            registry.add("spring.datasource.url", postgres::getJdbcUrl)
            registry.add("spring.datasource.username", postgres::getUsername)
            registry.add("spring.datasource.password", postgres::getPassword)
        }
    }
}
