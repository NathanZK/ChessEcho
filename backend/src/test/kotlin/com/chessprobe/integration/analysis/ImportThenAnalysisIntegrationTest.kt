package com.chessprobe.integration.analysis

import com.chessprobe.domain.ChessAccount
import com.chessprobe.domain.Platform
import com.chessprobe.domain.PlayerColor
import com.chessprobe.domain.TimeControl
import com.chessprobe.dto.ImportGamesRequest
import com.chessprobe.service.ChessComClient
import com.chessprobe.service.GameImportService
import org.junit.jupiter.api.Test
import org.mockito.kotlin.any
import org.mockito.kotlin.doAnswer
import org.mockito.kotlin.whenever
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.test.mock.mockito.MockBean
import org.springframework.http.HttpStatus
import java.util.UUID
import kotlin.test.assertEquals

/** The real import pipeline followed by account analysis (#897 AC1 and AC5); only Chess.com and the engine are fakes. */
class ImportThenAnalysisIntegrationTest : AnalysisIntegrationFixture() {
    @Autowired
    private lateinit var gameImportService: GameImportService

    @MockBean
    private lateinit var chessComClient: ChessComClient

    @Test
    fun `a completed import starts no analysis job and writes no engine analysis`() {
        val username = username()

        val account = import(username, "2024-01" to RUY_LOPEZ)

        assertEquals(emptyList(), queue.keys(account.id))
        assertEquals(emptyList(), engineCalls.toList())
        assertEquals(0, count("SELECT count(*) FROM engine_analysis"))
        assertEquals(0, count("SELECT count(*) FROM account_analysis WHERE chess_account_id = '${account.id}'"))
        assertEquals(
            0,
            count("SELECT count(*) FROM game WHERE chess_account_id = '${account.id}' AND analysis_requested_at IS NOT NULL"),
        )
        // Not vacuous: the import left eligible positions that an analysis would take.
        assertEquals("NOT_ANALYSED", status(username)["state"].asText())
        assertEquals(2, status(username)["newGamesSinceAnalysis"].asInt())
    }

    @Test
    fun `starts over the positions of several imports without an import job id`() {
        val username = username()
        import(username, "2023-05" to RUY_LOPEZ)
        val account = import(username, "2024-01" to QUEENS_GAMBIT)
        assertEquals(2, count("SELECT count(*) FROM async_job WHERE chess_account_id = '${account.id}'"))

        val started = start(username)

        assertEquals(4, started["positionsTotal"].asInt())
        awaitIdle(account)
        assertEquals(4, engineCalls.size)
    }

    @Test
    fun `starts for an account whose only import was long ago`() {
        val username = username()
        val account = import(username, "2019-01" to RUY_LOPEZ)
        jdbcTemplate.update(
            "UPDATE async_job SET created_at = ?, updated_at = ? WHERE chess_account_id = ?",
            java.sql.Timestamp.from(java.time.Instant.parse("2019-02-01T00:00:00Z")),
            java.sql.Timestamp.from(java.time.Instant.parse("2019-02-01T00:00:00Z")),
            account.id,
        )

        val started = start(username)

        assertEquals("RUNNING", started["state"].asText())
        assertEquals(2, started["positionsTotal"].asInt())
        awaitIdle(account)
    }

    private fun username() = "imp-${UUID.randomUUID().toString().take(8)}"

    /** Runs a real guest import of two identical games played in [month], so their positions meet the threshold. */
    private fun import(
        username: String,
        month: Pair<String, String>,
    ): ChessAccount {
        val (yearMonth, moves) = month
        val archive = "https://api.chess.com/pub/player/$username/games/${yearMonth.replace('-', '/')}"
        val games =
            (1..2).map {
                mapOf(
                    "url" to "https://www.chess.com/game/live/${UUID.randomUUID()}",
                    "pgn" to "[White \"$username\"]\n[Black \"opponent\"]\n[Result \"1-0\"]\n\n$moves 1-0",
                    "time_class" to "blitz",
                    "rules" to "chess",
                    "end_time" to 1704067200L,
                    "white" to mapOf("username" to username, "result" to "win"),
                    "black" to mapOf("username" to "opponent", "result" to "resigned"),
                )
            }
        doAnswer { true }.whenever(chessComClient).playerExists(any())
        doAnswer { listOf(archive) }.whenever(chessComClient).fetchArchiveUrls(any())
        doAnswer { games }.whenever(chessComClient).fetchMonthlyGames(any())
        val request =
            ImportGamesRequest(
                username = username,
                platform = Platform.CHESS_COM,
                timeControls = listOf(TimeControl.BLITZ),
                playerColor = PlayerColor.BOTH,
                fromDate = yearMonth,
                toDate = yearMonth,
            )
        val job = gameImportService.createImportJob(request)
        gameImportService.executeImportJob(job.id, request)
        await("import of $yearMonth") { asyncJobRepository.findById(job.id).orElseThrow().status in setOf("COMPLETED", "FAILED") }
        assertEquals("COMPLETED", asyncJobRepository.findById(job.id).orElseThrow().status)
        return requireNotNull(chessAccountRepository.findByPlatformAndUsernameIgnoreCase("CHESS_COM", username))
            .also(::track)
    }

    private fun status(username: String) = get("/api/analysis/status?username=$username").json()

    private fun start(username: String) =
        post("/api/analysis/start", mapOf("username" to username)).let {
            assertEquals(HttpStatus.ACCEPTED, it.statusCode, it.body)
            it.json()
        }

    private fun count(sql: String): Int = requireNotNull(jdbcTemplate.queryForObject(sql, Int::class.java))
}
