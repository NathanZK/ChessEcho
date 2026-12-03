package com.chessprobe.integration.analysis

import com.chessprobe.domain.ChessAccount
import com.chessprobe.domain.Game
import com.chessprobe.repository.PositionOccurrenceRepository
import com.chessprobe.service.auth.EstablishedSession
import com.fasterxml.jackson.databind.JsonNode
import org.junit.jupiter.api.Test
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.http.HttpHeaders
import org.springframework.http.HttpStatus
import java.time.Instant
import java.util.UUID
import java.util.concurrent.Semaphore
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/** PostgreSQL contract of background game analysis, its stored read and the game list (#889). */
class GameAnalysisIntegrationTest : AnalysisIntegrationFixture() {
    @Autowired
    private lateinit var positionOccurrenceRepository: PositionOccurrenceRepository

    @Test
    fun `starts in the background, reads plies in move order while running and finishes ANALYZED`() {
        val account = account()
        val game = game(account)
        val session = owner(account)
        gate = Semaphore(2)

        val started = analyze(game, session)

        assertEquals(HttpStatus.ACCEPTED, started.statusCode, started.body)
        await("two plies") { read(game, session)["movesAnalysed"].asInt() == 2 }
        val during = read(game, session)
        assertEquals("IN_PROGRESS", during["analysisStatus"].asText())
        assertEquals(6, during["movesTotal"].asInt())
        assertEquals(listOf(1, 2), during["plies"].map { it["plyNumber"].asInt() })
        val listed = listed(account, session, game)
        assertEquals("IN_PROGRESS", listed["analysisStatus"].asText())
        assertEquals(2, listed["movesAnalysed"].asInt())
        assertEquals(6, listed["movesTotal"].asInt())

        gate!!.release(RELEASE_ALL)
        awaitIdle(account)
        val after = read(game, session)
        assertEquals("ANALYZED", after["analysisStatus"].asText())
        assertEquals((1..6).toList(), after["plies"].map { it["plyNumber"].asInt() })
        assertEquals(listOf("WHITE", "BLACK"), after["plies"].take(2).map { it["playerColor"].asText() })
    }

    @Test
    fun `reading never runs the engine and an unrequested game has no plies`() {
        val account = account()
        val first = game(account)
        val twin = game(account)
        val session = owner(account)

        val before = read(first, session)
        assertEquals("NOT_ANALYZED", before["analysisStatus"].asText())
        assertEquals(0, before["plies"].size())
        assertEquals(emptyList(), engineCalls.toList())

        analyze(first, session)
        awaitIdle(account)
        engineCalls.clear()
        read(first, session)
        // Every ply of the twin is evaluated, but nobody asked for it.
        assertEquals("NOT_ANALYZED", read(twin, session)["analysisStatus"].asText())
        assertEquals(0, read(twin, session)["plies"].size())
        assertEquals(emptyList(), engineCalls.toList())

        // Asking for it records the request and has nothing left to run.
        val asked = analyze(twin, session)
        assertEquals("ANALYZED", asked.json()["analysisStatus"].asText())
        assertEquals(emptyList(), queue.keys(account.id))
    }

    @Test
    fun `a second start joins and another game waits its turn`() {
        val account = account()
        val first = game(account)
        val second = game(account, QUEENS_GAMBIT)
        val session = owner(account)
        gate = Semaphore(0)

        analyze(first, session)
        val joined = analyze(first, session)
        val queued = analyze(second, session)

        assertEquals("IN_PROGRESS", joined.json()["analysisStatus"].asText())
        assertEquals("WAITING", queued.json()["analysisStatus"].asText())
        assertEquals("WAITING", listed(account, session, second)["analysisStatus"].asText())
        assertEquals(listOf("game:${first.id}", "game:${second.id}"), queue.keys(account.id))
        gate!!.release(RELEASE_ALL)
        awaitIdle(account)
        assertEquals("ANALYZED", read(second, session)["analysisStatus"].asText())
        assertEquals(12, engineCalls.size)
    }

    @Test
    fun `a failed job reads PARTLY_ANALYZED or NOT_ANALYZED and continuing analyses only missing plies`() {
        val account = account()
        val game = game(account)
        val session = owner(account)
        engineFails = true
        analyze(game, session)
        awaitIdle(account)
        assertEquals("NOT_ANALYZED", read(game, session)["analysisStatus"].asText())

        engineFails = false
        analyze(game, session)
        awaitIdle(account)
        // Drop the last two positions' analyses: what a job stopped by a restart leaves.
        jdbcTemplate.update(
            "DELETE FROM engine_analysis WHERE position_id IN (SELECT id FROM position WHERE fen IN (?, ?))",
            engineCalls[engineCalls.size - 1],
            engineCalls[engineCalls.size - 2],
        )
        val partly = listed(account, session, game)
        assertEquals("PARTLY_ANALYZED", partly["analysisStatus"].asText())
        assertEquals(4, partly["movesAnalysed"].asInt())
        assertEquals(6, partly["movesTotal"].asInt())

        engineCalls.clear()
        analyze(game, session)
        awaitIdle(account)
        assertEquals(2, engineCalls.size)
        assertEquals("ANALYZED", read(game, session)["analysisStatus"].asText())
    }

    @Test
    fun `no free capacity answers 429 and records nothing, and a queued job that finds none stops`() {
        val account = account()
        val game = game(account)
        val session = owner(account)

        holdAllPermits().use {
            val busy = analyze(game, session)

            assertEquals(HttpStatus.TOO_MANY_REQUESTS, busy.statusCode)
            assertEquals("5", busy.headers.getFirst(HttpHeaders.RETRY_AFTER))
            assertEquals("NOT_ANALYZED", busy.json()["analysisStatus"].asText())
            assertEquals(emptyList(), queue.keys(account.id))
            val guest = post("/api/games/${game.id}/analyze", mapOf("username" to account.username))
            assertEquals(HttpStatus.TOO_MANY_REQUESTS, guest.statusCode)
            assertTrue(guest.json()["accessToken"] == null)
        }
        assertEquals("NOT_ANALYZED", read(game, session)["analysisStatus"].asText())

        // Partly analysed, then queued behind an account job while no capacity is free.
        analyze(game, session)
        awaitIdle(account)
        jdbcTemplate.update(
            "DELETE FROM engine_analysis WHERE position_id IN (SELECT id FROM position WHERE fen = ?)",
            engineCalls.last(),
        )
        repeat(2) { game(account, QUEENS_GAMBIT) }
        holdAllPermits().use {
            post("/api/analysis/start", mapOf("accountId" to account.id), session)
            assertEquals(HttpStatus.ACCEPTED, analyze(game, session).statusCode)
            awaitIdle(account)
        }
        val partly = read(game, session)
        assertEquals("PARTLY_ANALYZED", partly["analysisStatus"].asText())
        assertEquals(5, partly["movesAnalysed"].asInt())
    }

    @Test
    fun `counts only the account's mistakes and blunders, on the band boundaries, from current evaluations`() {
        val account = account()
        val game = game(account, asWhite = true)
        val session = owner(account)
        scores["e4"] = BEST_CP - 80 // exactly 0.80: a mistake
        scores["Nf3"] = BEST_CP - 150 // exactly 1.50: a blunder
        scores["Bb5"] = BEST_CP - 79
        scores["e5"] = BEST_CP - 300 // the opponent's
        scores["Nc6"] = BEST_CP - 90 // the opponent's

        analyze(game, session)
        awaitIdle(account)

        val full = listed(account, session, game)
        assertEquals(1, full["mistakeCount"].asInt())
        assertEquals(1, full["blunderCount"].asInt())
        val severities = read(game, session)["plies"].associate { it["movePlayed"].asText() to it["weaknessSeverity"].asText() }
        assertEquals("MISTAKE", severities["e4"])
        assertEquals("BLUNDER", severities["Nf3"])

        jdbcTemplate.update("DELETE FROM engine_move_evaluation WHERE move = 'Nf3'")
        val partly = listed(account, session, game)
        assertEquals("PARTLY_ANALYZED", partly["analysisStatus"].asText())
        assertEquals(0, partly["blunderCount"].asInt())
        analyze(game, session)
        awaitIdle(account)
        assertEquals(1, listed(account, session, game)["blunderCount"].asInt())
    }

    @Test
    fun `lists opening, length and the account's own result, newest first, 50 to a page`() {
        val account = account()
        val session = owner(account)
        val at = Instant.parse("2026-03-01T00:00:00Z")
        val both =
            game(
                account,
                tags = "[ECO \"C65\"]\n[ECOUrl \"https://www.chess.com/openings/Ruy-Lopez-Opening\"]\n",
                asWhite = false,
                result = "win", // White won, so the account, Black, lost
                playedAt = at.plusSeconds(3),
            )
        val ecoOnly = game(account, tags = "[ECO \"C65\"]\n", result = "win", playedAt = at.plusSeconds(2))
        val neither = game(account, result = "agreed", playedAt = at.plusSeconds(1))
        val odd = game(account, result = "unheard-of", playedAt = at)

        val games = list(account, session)["content"]

        assertEquals(listOf(both, ecoOnly, neither, odd).map { it.id.toString() }, games.map { it["id"].asText() })
        assertEquals(listOf("LOSS", "WIN", "DRAW", null), games.map { it["result"].textValue() })
        assertEquals("Ruy Lopez Opening", games[0]["openingName"].asText())
        assertEquals("C65", games[0]["eco"].asText())
        assertTrue(games[1]["openingName"].isNull)
        assertEquals("C65", games[1]["eco"].asText())
        assertTrue(games[2]["openingName"].isNull && games[2]["eco"].isNull)
        assertEquals(listOf(6, 6, 6, 6), games.map { it["moveCount"].asInt() })
        assertTrue(games.all { it["analysisStatus"].asText() == "NOT_ANALYZED" && it["mistakeCount"].isNull })
        assertEquals(50, list(account, session)["size"].asInt())
        assertEquals("LOSS", read(both, session)["result"].asText())
    }

    @Test
    fun `the result is still the account's when the moves cannot be replayed`() {
        val account = account()
        val session = owner(account)
        val game = game(account, asWhite = false, result = "win")
        jdbcTemplate.update("UPDATE game SET pgn = ? WHERE id = ?", "1. e4 Zz9 *", game.id)

        val listed = listed(account, session, game)

        assertEquals("LOSS", listed["result"].asText())
        assertTrue(listed["moveCount"].isNull)
    }

    @Test
    fun `a game from a set-up position has nothing to analyse`() {
        val account = account()
        val session = owner(account)
        val game =
            game(
                account,
                moves = "1. Ke2 Ke7",
                tags = "[SetUp \"1\"]\n[FEN \"4k3/8/8/8/8/8/8/4K3 w - - 0 1\"]\n",
            )

        val started = analyze(game, session)

        assertEquals(HttpStatus.ACCEPTED, started.statusCode, started.body)
        assertEquals("NOT_ANALYZED", started.json()["analysisStatus"].asText())
        assertEquals(0, started.json()["movesTotal"].asInt())
        assertEquals(2, listed(account, session, game)["moveCount"].asInt())
        assertEquals(emptyList(), engineCalls.toList())
    }

    @Test
    fun `a guest analyses a game of their username and reads it only with the access token`() {
        val account = account()
        val game = game(account)
        val other = account()
        val otherGame = game(other, QUEENS_GAMBIT)

        assertEquals(HttpStatus.BAD_REQUEST, post("/api/games/${game.id}/analyze").statusCode)
        val mismatched = post("/api/games/${otherGame.id}/analyze", mapOf("username" to account.username))
        assertEquals(HttpStatus.NOT_FOUND, mismatched.statusCode)
        val started = post("/api/games/${game.id}/analyze", mapOf("username" to account.username))
        assertEquals(HttpStatus.ACCEPTED, started.statusCode, started.body)
        val token = started.json()["accessToken"].asText()
        awaitIdle(account)
        val otherToken =
            post("/api/games/${otherGame.id}/analyze", mapOf("username" to other.username)).json()["accessToken"].asText()
        awaitIdle(other)

        val mine = get("/api/games/${game.id}/analysis", token = token)
        assertEquals("ANALYZED", mine.json()["analysisStatus"].asText())
        assertEquals(HttpStatus.NOT_FOUND, get("/api/games/${game.id}/analysis").statusCode)
        assertEquals(HttpStatus.NOT_FOUND, get("/api/games/${game.id}/analysis", token = otherToken).statusCode)
        assertEquals(HttpStatus.NOT_FOUND, get("/api/games/${otherGame.id}/analysis", token = token).statusCode)
        assertEquals(HttpStatus.NOT_FOUND, get("/api/games/${UUID.randomUUID()}/analysis", token = token).statusCode)

        val path = "/api/games?username=${account.username}"
        assertEquals("ANALYZED", get(path, token = token).json()["content"][0]["analysisStatus"].asText())
        val anonymous = get(path).json()["content"][0]
        assertEquals("NOT_ANALYZED", anonymous["analysisStatus"].asText())
        assertTrue(anonymous["mistakeCount"].isNull)
        val saved =
            jdbcTemplate.queryForObject(
                "SELECT count(*) FROM account_connection WHERE chess_account_id = ?",
                Long::class.java,
                account.id,
            )
        assertEquals(0L, saved)
    }

    @Test
    fun `any signed-in user may analyse and read an existing game`() {
        val account = account()
        val game = game(account)
        val stranger = session()

        assertEquals(HttpStatus.ACCEPTED, analyze(game, stranger).statusCode)
        awaitIdle(account)
        assertEquals("ANALYZED", read(game, stranger)["analysisStatus"].asText())
        assertEquals(HttpStatus.NOT_FOUND, get("/api/games/${UUID.randomUUID()}/analysis", stranger).statusCode)
        assertEquals(HttpStatus.NOT_FOUND, post("/api/games/${UUID.randomUUID()}/analyze", session = stranger).statusCode)
    }

    @Test
    fun `an occurrence's game reads analysed exactly when the game is ANALYZED`() {
        val account = account()
        val session = owner(account)
        val game = game(account)
        val twin = game(account)
        analyze(game, session)
        awaitIdle(account)
        // Plies 3 and 5 are the account's recorded positions.
        val position =
            positionOccurrenceRepository
                .findAllByGameIdOrderByPlyNumberAsc(game.id)
                .first()
                .position.id

        fun analysedByGame(
            viewer: EstablishedSession? = session,
            token: String? = null,
        ): Map<String, Boolean> {
            val selector = if (viewer != null) "accountId=${account.id}" else "username=${account.username}"
            return get("/api/positions/$position/occurrences?$selector&playerColor=WHITE", viewer, token)
                .json()["occurrences"]
                .associate { it["gameId"].asText() to it["gameAnalysed"].asBoolean() }
        }

        // Every ply of the twin is evaluated, but it was never requested.
        val expected = mapOf(game.id.toString() to true, twin.id.toString() to false)
        assertEquals(expected, analysedByGame())

        // A guest learns a game's analysis status only with the account's access token (#889 AC8).
        val token =
            post("/api/games/${game.id}/analyze", mapOf("username" to account.username)).json()["accessToken"].asText()
        assertEquals(expected, analysedByGame(viewer = null, token = token))
        assertEquals(expected.mapValues { false }, analysedByGame(viewer = null))
        assertEquals(expected.mapValues { false }, analysedByGame(viewer = null, token = "not-the-token"))

        jdbcTemplate.update("DELETE FROM engine_move_evaluation WHERE move = 'a6'")
        assertEquals(false, analysedByGame()[game.id.toString()])
    }

    private fun analyze(
        game: Game,
        session: EstablishedSession,
    ) = post("/api/games/${game.id}/analyze", session = session)

    private fun read(
        game: Game,
        session: EstablishedSession,
    ): JsonNode {
        val response = get("/api/games/${game.id}/analysis", session)
        assertEquals(HttpStatus.OK, response.statusCode, response.body)
        return response.json()
    }

    private fun list(
        account: ChessAccount,
        session: EstablishedSession,
    ): JsonNode = get("/api/games?accountId=${account.id}", session).json()

    private fun listed(
        account: ChessAccount,
        session: EstablishedSession,
        game: Game,
    ): JsonNode = list(account, session)["content"].single { it["id"].asText() == game.id.toString() }
}
