package com.chessprobe.integration.analysis

import com.chessprobe.domain.ChessAccount
import org.junit.jupiter.api.Test
import org.springframework.http.HttpEntity
import org.springframework.http.HttpHeaders
import org.springframework.http.HttpMethod
import org.springframework.http.HttpStatus
import java.time.Instant
import java.util.concurrent.CompletableFuture
import java.util.concurrent.Semaphore
import kotlin.test.assertEquals
import kotlin.test.assertNotEquals
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

/** PostgreSQL contract of account-wide analysis (#897). */
class AccountAnalysisIntegrationTest : AnalysisIntegrationFixture() {
    @Test
    fun `starts every eligible position without an import job id and finishes as ANALYSED`() {
        val account = account()
        // Two imports long apart; neither leaves an import job behind.
        repeat(2) { game(account, RUY_LOPEZ, playedAt = Instant.parse("2019-01-01T00:00:00Z")) }
        repeat(2) { game(account, QUEENS_GAMBIT) }
        val session = owner(account)

        val started = start(account, session = session)

        assertEquals(HttpStatus.ACCEPTED, started.statusCode, started.body)
        assertEquals("RUNNING", started.json()["state"].asText())
        assertEquals(0, started.json()["positionsAnalysed"].asInt())
        assertEquals(4, started.json()["positionsTotal"].asInt())
        assertTrue(started.json()["accessToken"] == null, "signed-in callers get no token")
        awaitIdle(account)
        val after = status(account, session = session).json()
        assertEquals("ANALYSED", after["state"].asText())
        assertEquals(0, after["newGamesSinceAnalysis"].asInt())
        assertEquals(4, engineCalls.size)
    }

    @Test
    fun `two simultaneous starts share one job and its progress`() {
        val account = account()
        repeat(2) { game(account) }
        val session = owner(account)
        gate = Semaphore(0)

        val starts = (1..2).map { CompletableFuture.supplyAsync { start(account, session = session) } }.map { it.get() }

        starts.forEach {
            assertEquals(HttpStatus.ACCEPTED, it.statusCode, it.body)
            assertEquals(2, it.json()["positionsTotal"].asInt())
        }
        assertEquals(listOf("account"), queue.keys(account.id))
        gate!!.release(1)
        await("one position") { status(account, session = session).json()["positionsAnalysed"].asInt() == 1 }
        assertEquals("RUNNING", status(account, session = session).json()["state"].asText())
        gate!!.release(RELEASE_ALL)
        awaitIdle(account)
        assertEquals(2, engineCalls.size)
    }

    @Test
    fun `an account start waits for a running game analysis and a game start waits for the account's`() {
        val account = account()
        repeat(2) { game(account) }
        val other = game(account, SICILIAN)
        val session = owner(account)
        gate = Semaphore(0)

        post("/api/games/${other.id}/analyze", session = session)
        val started = start(account, session = session)

        assertEquals("RUNNING", started.json()["state"].asText())
        assertEquals(listOf("game:${other.id}", "account"), queue.keys(account.id))
        gate!!.release(RELEASE_ALL)
        awaitIdle(account)
        assertEquals("ANALYSED", status(account, session = session).json()["state"].asText())

        repeat(2) { game(account, QUEENS_GAMBIT) }
        val queued = game(account, "1. c4 e5 2. g3 Nf6")
        gate = Semaphore(0)
        start(account, session = session)
        val waiting = post("/api/games/${queued.id}/analyze", session = session)
        assertEquals("WAITING", waiting.json()["analysisStatus"].asText())
    }

    @Test
    fun `starts nothing when no eligible position is missing`() {
        val empty = account()
        val belowThreshold = account()
        game(belowThreshold, SICILIAN)
        val analysed = account()
        repeat(2) { game(analysed) }
        val session = owner(analysed)
        start(analysed, session = session)
        awaitIdle(analysed)
        engineCalls.clear()

        listOf(
            Triple(empty, "NO_GAMES", start(empty)),
            Triple(belowThreshold, "ANALYSED", start(belowThreshold)),
            Triple(analysed, "ANALYSED", start(analysed, session = session)),
        ).forEach { (account, state, response) ->
            assertEquals(HttpStatus.OK, response.statusCode, response.body)
            assertEquals(state, response.json()["state"].asText())
            assertEquals(emptyList(), queue.keys(account.id))
        }
        assertEquals(emptyList(), engineCalls.toList())
    }

    @Test
    fun `importing games starts no analysis`() {
        val account = account()
        repeat(2) { game(account) }

        assertEquals(emptyList(), queue.keys(account.id))
        assertEquals(emptyList(), engineCalls.toList())
        val status = status(account).json()
        assertEquals("NOT_ANALYSED", status["state"].asText())
        assertEquals(2, status["newGamesSinceAnalysis"].asInt())
    }

    @Test
    fun `an engine failure leaves STOPPED and continuing analyses only what is missing`() {
        val account = account()
        repeat(2) { game(account) }
        val session = owner(account)
        engineFails = true
        start(account, session = session)
        awaitIdle(account)

        val stopped = status(account, session = session).json()
        assertEquals("STOPPED", stopped["state"].asText())
        assertEquals(0, stopped["positionsAnalysed"].asInt())
        assertEquals(2, stopped["positionsTotal"].asInt())
        assertEquals(2, stopped["newGamesSinceAnalysis"].asInt())

        engineFails = false
        assertEquals(HttpStatus.ACCEPTED, start(account, session = session).statusCode)
        awaitIdle(account)
        assertEquals("ANALYSED", status(account, session = session).json()["state"].asText())
    }

    @Test
    fun `continuing after a partial failure analyses only the position still missing`() {
        val account = account()
        repeat(2) { game(account) }
        val session = owner(account)
        failingMove = "Bb5"
        start(account, session = session)
        awaitIdle(account)
        val stopped = status(account, session = session).json()
        assertEquals("STOPPED", stopped["state"].asText())
        assertEquals(1, stopped["positionsAnalysed"].asInt())
        assertEquals(2, stopped["positionsTotal"].asInt())

        failingMove = null
        engineCalls.clear()
        val continued = start(account, session = session).json()
        awaitIdle(account)

        assertEquals(1, continued["positionsTotal"].asInt())
        assertEquals(1, engineCalls.size)
        assertEquals("ANALYSED", status(account, session = session).json()["state"].asText())
    }

    @Test
    fun `a job lost in a restart reads STOPPED, with its progress`() {
        val account = account()
        repeat(2) { game(account) }
        val session = owner(account)
        gate = Semaphore(1)
        start(account, session = session)
        await("one position") { engineCalls.size == 2 }
        // What a restart leaves behind: the record still RUNNING and nothing in memory.
        val record = jdbcTemplate.queryForMap("SELECT * FROM account_analysis WHERE chess_account_id = ?", account.id)
        gate!!.release(RELEASE_ALL)
        awaitIdle(account)
        jdbcTemplate.update("DELETE FROM engine_analysis WHERE position_id IN (SELECT id FROM position WHERE fen = ?)", engineCalls[1])
        jdbcTemplate.update("UPDATE account_analysis SET run_state = ? WHERE chess_account_id = ?", record["run_state"], account.id)

        val status = status(account, session = session).json()

        assertEquals("STOPPED", status["state"].asText())
        assertEquals(1, status["positionsAnalysed"].asInt())
        assertEquals(2, status["positionsTotal"].asInt())
    }

    @Test
    fun `running out of engine capacity reads PARTLY_ANALYSED`() {
        val account = account()
        repeat(2) { game(account) }
        val session = owner(account)

        holdAllPermits().use {
            start(account, session = session)
            awaitIdle(account)
        }

        val status = status(account, session = session).json()
        assertEquals("PARTLY_ANALYSED", status["state"].asText())
        assertEquals(0, status["positionsAnalysed"].asInt())
        assertEquals(2, status["positionsTotal"].asInt())
    }

    @Test
    fun `counts only games with an eligible unanalysed position as new`() {
        val account = account()
        val session = owner(account)
        assertEquals(0, status(account, session = session).json()["newGamesSinceAnalysis"].asInt())
        repeat(2) { game(account) }
        assertEquals(2, status(account, session = session).json()["newGamesSinceAnalysis"].asInt())
        start(account, session = session)
        awaitIdle(account)

        repeat(12) { game(account, QUEENS_GAMBIT) }
        game(account, SICILIAN) // its positions stay below the threshold

        val withNew = status(account, session = session).json()
        assertEquals("ANALYSED", withNew["state"].asText())
        assertEquals(12, withNew["newGamesSinceAnalysis"].asInt())
        start(account, session = session)
        awaitIdle(account)
        assertEquals(0, status(account, session = session).json()["newGamesSinceAnalysis"].asInt())
    }

    @Test
    fun `a signed-in caller reaches only an account they are connected to`() {
        val account = account()
        owner(account)
        val stranger = session()

        assertEquals(HttpStatus.FORBIDDEN, status(account, session = stranger).statusCode)
        assertEquals(HttpStatus.FORBIDDEN, start(account, session = stranger).statusCode)
        assertEquals(HttpStatus.BAD_REQUEST, get("/api/analysis/status?username=${account.username}", stranger).statusCode)
        assertEquals(HttpStatus.UNAUTHORIZED, get("/api/analysis/status?accountId=${account.id}").statusCode)
        val noCsrf = post("/api/analysis/start", mapOf("username" to account.username), csrf = false)
        assertEquals(HttpStatus.FORBIDDEN, noCsrf.statusCode)
    }

    @Test
    fun `a guest reads and joins a running analysis only with its access token`() {
        val account = account()
        repeat(2) { game(account) }
        val otherAccount = account()
        repeat(2) { game(otherAccount, QUEENS_GAMBIT) }
        assertEquals("NOT_ANALYSED", status(account).json()["state"].asText())
        gate = Semaphore(0)

        val token = start(account).json()["accessToken"].asText()
        val otherToken = start(otherAccount).json()["accessToken"].asText()

        assertEquals(HttpStatus.UNAUTHORIZED, status(account).statusCode)
        assertEquals(HttpStatus.UNAUTHORIZED, status(account, token = otherToken).statusCode)
        assertEquals("RUNNING", status(account, token = token).json()["state"].asText())
        val intruder = start(account)
        assertEquals(HttpStatus.CONFLICT, intruder.statusCode)
        assertEquals("ANALYSIS_ALREADY_RUNNING", intruder.json()["error"].asText())
        val joined = start(account, token = token)
        assertEquals(token, joined.json()["accessToken"].asText())
        assertEquals(listOf("account"), queue.keys(account.id))
        val stored =
            jdbcTemplate.queryForObject(
                "SELECT guest_token_hash FROM account_analysis WHERE chess_account_id = ?",
                String::class.java,
                account.id,
            )
        assertNotNull(stored)
        assertNotEquals(token, stored)

        gate!!.release(RELEASE_ALL)
        awaitIdle(account)
        val next = start(account).json()["accessToken"].asText()
        assertNotEquals(token, next)
        assertEquals(HttpStatus.UNAUTHORIZED, status(account, token = token).statusCode)
        assertEquals("ANALYSED", status(account, token = next).json()["state"].asText())
    }

    @Test
    fun `a guest without a token sees the account's state but nothing of a signed-in user's analysis`() {
        val account = account()
        repeat(2) { game(account) }
        val session = owner(account)
        gate = Semaphore(0)
        start(account, session = session)

        val duringRun = status(account)
        assertEquals(HttpStatus.OK, duringRun.statusCode, duringRun.body)
        assertEquals("NOT_ANALYSED", duringRun.json()["state"].asText())
        assertEquals(2, duringRun.json()["newGamesSinceAnalysis"].asInt())
        assertTrue(duringRun.json()["positionsTotal"] == null)

        engineFails = true
        gate!!.release(RELEASE_ALL)
        awaitIdle(account)
        assertEquals("STOPPED", status(account, session = session).json()["state"].asText())
        val afterFailure = status(account).json()
        assertEquals("NOT_ANALYSED", afterFailure["state"].asText())
        assertTrue(afterFailure["positionsAnalysed"] == null)
    }

    @Test
    fun `the browser may send the access token header`() {
        val headers =
            HttpHeaders().apply {
                origin = "http://localhost:3000"
                accessControlRequestMethod = HttpMethod.GET
                accessControlRequestHeaders = listOf("X-Analysis-Token")
            }

        val preflight =
            restTemplate.exchange("/api/analysis/status", HttpMethod.OPTIONS, HttpEntity<Void>(headers), String::class.java)

        assertEquals(HttpStatus.OK, preflight.statusCode)
    }

    private fun status(
        account: ChessAccount,
        session: com.chessprobe.service.auth.EstablishedSession? = null,
        token: String? = null,
    ) = get(
        "/api/analysis/status?" + if (session != null) "accountId=${account.id}" else "username=${account.username}",
        session,
        token,
    )

    private fun start(
        account: ChessAccount,
        session: com.chessprobe.service.auth.EstablishedSession? = null,
        token: String? = null,
    ) = post(
        "/api/analysis/start",
        if (session != null) mapOf("accountId" to account.id) else mapOf("username" to account.username),
        session,
        token,
    )
}
