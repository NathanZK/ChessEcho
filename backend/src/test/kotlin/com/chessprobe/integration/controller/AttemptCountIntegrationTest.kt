package com.chessprobe.integration.controller

import com.chessprobe.domain.Position
import com.chessprobe.service.GameParserService
import com.chessprobe.service.auth.EstablishedSession
import com.fasterxml.jackson.databind.JsonNode
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Test
import org.springframework.http.HttpMethod
import org.springframework.http.HttpStatus
import java.util.UUID
import kotlin.test.assertEquals
import kotlin.test.assertTrue

private const val FEN = "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2"

/** #906: the counts reads, computed from the user's recorded attempts. */
class AttemptCountIntegrationTest : RecurringWeaknessApiFixture() {
    private val attempts = mutableListOf<UUID>()

    @AfterEach
    fun removeAttempts() {
        attempts.forEach { jdbcTemplate.update("DELETE FROM training_attempt WHERE id = ?", it) }
    }

    /** The owner of an account that reached one stored position with the [FEN] hash. */
    private fun playedPosition(): Pair<Owner, Position> {
        val owner = owner()
        val hash = GameParserService.generateHash(FEN)
        val position = positionRepository.findByHash(hash) ?: positionRepository.save(Position(hash = hash, fen = FEN))
        occurrence(game(owner.account), position)
        return owner to position
    }

    private fun attempt(
        position: String,
        solved: Boolean,
        elapsedMs: Long? = null,
        outcome: String = "SUBMITTED",
        extra: String = "",
        session: EstablishedSession? = null,
        accountId: UUID? = null,
    ) {
        val id = UUID.randomUUID()
        attempts += id
        val time = elapsedMs?.let { ""","elapsedMs":$it""" }.orEmpty()
        val account = accountId?.let { ""","accountId":"$it"""" }.orEmpty()
        val body =
            """{"attemptId":"$id","puzzleId":"p","mode":"STOPWATCH","outcome":"$outcome","solved":$solved,""" +
                """$position$time$account$extra}"""
        val response = exchange("/api/puzzles/attempt", HttpMethod.POST, owner = session, body = body)
        assertEquals(HttpStatus.OK, response.statusCode, response.body)
    }

    private fun Owner.attempt(
        position: Position,
        solved: Boolean,
        elapsedMs: Long? = null,
        outcome: String = "SUBMITTED",
        extra: String = "",
    ) = attempt(""""positionId":"${position.id}"""", solved, elapsedMs, outcome, extra, session, account.id)

    private fun Owner.counts(position: Position): JsonNode =
        json(
            exchange(
                "/api/puzzles/${position.id}/attempt-count?accountId=${account.id}&playerColor=WHITE",
                owner = session,
            ),
        )

    private fun fenCounts(
        fen: String,
        session: EstablishedSession?,
        color: String = "WHITE",
    ) = exchange("/api/puzzles/attempt-count?fen=$fen&playerColor=$color", owner = session)

    private fun JsonNode.assertCounts(
        solved: Int,
        failed: Int,
        best: Long?,
        last: Long?,
    ) {
        assertEquals(solved, path("solvedCount").asInt(), toString())
        assertEquals(failed, path("failedCount").asInt(), toString())
        listOf("bestSolvedMs" to best, "lastSolvedMs" to last).forEach { (name, expected) ->
            assertTrue(has(name), "$name is always present: $this")
            assertEquals(expected, get(name).takeUnless { it.isNull }?.asLong(), toString())
        }
    }

    @Test
    fun `solved, failed and expired attempts are counted and cancelled ones are not`() {
        val (owner, position) = playedPosition()
        owner.counts(position).assertCounts(0, 0, null, null)

        owner.attempt(position, solved = true)
        owner.attempt(position, solved = false, elapsedMs = 3_000)
        owner.attempt(position, solved = true, elapsedMs = 30_000, outcome = "EXPIRED")
        owner.attempt(position, solved = true, elapsedMs = 1_000, outcome = "CANCELLED")

        owner.counts(position).assertCounts(solved = 1, failed = 2, best = null, last = null)
    }

    @Test
    fun `best is the fastest solve and last the newest timed solve`() {
        val (owner, position) = playedPosition()

        owner.attempt(position, solved = false, elapsedMs = 2_000)
        owner.attempt(position, solved = true, elapsedMs = 20_000)
        owner.counts(position).assertCounts(1, 1, 20_000, 20_000)

        owner.attempt(position, solved = true, elapsedMs = 30_000)
        owner.attempt(position, solved = true)
        owner.counts(position).assertCounts(3, 1, 20_000, 30_000)
    }

    @Test
    fun `a hint-assisted solve counts as failed and sets no time`() {
        val (owner, position) = playedPosition()

        owner.attempt(position, solved = false, elapsedMs = 4_000)
        owner.attempt(position, solved = true, elapsedMs = 5_000, extra = ""","hintUsed":true""")

        owner.counts(position).assertCounts(0, 2, null, null)
    }

    @Test
    fun `a typed-in position shares counts with the stored position of the same hash, across accounts`() {
        val (owner, position) = playedPosition()
        val otherAccount = createTestAccount()
        val typed = """"fen":"${FEN.replace("0 2", "7 31")}","playerColor":"WHITE""""

        owner.attempt(position, solved = true, elapsedMs = 9_000)
        attempt(typed, solved = true, elapsedMs = 8_000, session = owner.session, accountId = otherAccount.id)

        owner.counts(position).assertCounts(2, 0, 8_000, 8_000)
        json(fenCounts(FEN, owner.session)).assertCounts(2, 0, 8_000, 8_000)
        json(fenCounts(FEN, owner.session, "BLACK")).assertCounts(0, 0, null, null)
    }

    @Test
    fun `another user's and guests' attempts are never counted`() {
        val (owner, position) = playedPosition()
        val other = owner()
        val typed = """"fen":"$FEN","playerColor":"WHITE""""

        attempt(typed, solved = true, elapsedMs = 1_000)
        attempt(typed, solved = false, session = other.session, accountId = owner.account.id)

        owner.counts(position).assertCounts(0, 0, null, null)
        json(fenCounts(FEN, other.session)).assertCounts(0, 1, null, null)
    }

    @Test
    fun `the typed-in read needs a session and a valid position`() {
        val session = session()

        assertEquals(HttpStatus.UNAUTHORIZED, fenCounts(FEN, null).statusCode)
        assertEquals(HttpStatus.BAD_REQUEST, fenCounts("not a fen", session).statusCode)
        assertEquals(HttpStatus.BAD_REQUEST, fenCounts(FEN, session, "BOTH").statusCode)
        assertEquals(HttpStatus.BAD_REQUEST, exchange("/api/puzzles/attempt-count?playerColor=WHITE", owner = session).statusCode)
    }
}
