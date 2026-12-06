package com.chessprobe.integration.controller

import com.chessprobe.service.GameParserService
import com.chessprobe.service.auth.EstablishedSession
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Test
import org.springframework.http.HttpMethod
import org.springframework.http.HttpStatus
import org.springframework.http.ResponseEntity
import java.util.UUID
import kotlin.test.assertEquals
import kotlin.test.assertNotEquals

private const val WHITE_FEN = "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2"

/** #906 (and the hint and countdown rules of #888): what `POST /api/puzzles/attempt` stores. */
class TrainingAttemptRecordIntegrationTest : RecurringWeaknessApiFixture() {
    private val attempts = mutableListOf<UUID>()

    @AfterEach
    fun removeAttempts() {
        attempts.forEach { jdbcTemplate.update("DELETE FROM training_attempt WHERE id = ?", it) }
    }

    private fun post(
        fields: String,
        owner: EstablishedSession? = null,
        mode: String = "STOPWATCH",
        outcome: String = "SUBMITTED",
    ): Pair<UUID, ResponseEntity<String>> {
        val id = UUID.randomUUID()
        attempts += id
        val body = """{"attemptId":"$id","puzzleId":"p","mode":"$mode","outcome":"$outcome",$fields}"""
        return id to exchange("/api/puzzles/attempt", HttpMethod.POST, owner = owner, body = body)
    }

    private fun typedIn(
        fen: String = WHITE_FEN,
        color: String = "WHITE",
    ) = """"fen":"$fen","playerColor":"$color""""

    // PostgreSQL returns booleans, bigints and uuids as such; SQLite returns integers and text for the same columns.
    private fun stored(id: UUID): Map<String, Any?> =
        jdbcTemplate.queryForMap("SELECT * FROM training_attempt WHERE id = ?", id).mapValues { (column, value) ->
            when {
                column in setOf("solved", "hint_used") && value is Number -> value.toInt() != 0
                column in setOf("elapsed_ms", "allowed_ms") && value is Number -> value.toLong()
                column in setOf("id", "app_user_id", "chess_account_id") && value is String -> UUID.fromString(value)
                else -> value
            }
        }

    private fun accepted(result: Pair<UUID, ResponseEntity<String>>): Map<String, Any?> {
        assertEquals(HttpStatus.OK, result.second.statusCode, result.second.body)
        return stored(result.first)
    }

    private fun rejected(
        fields: String,
        status: HttpStatus = HttpStatus.BAD_REQUEST,
        owner: EstablishedSession? = null,
    ) {
        val (id, response) = post(fields, owner)
        assertEquals(status, response.statusCode, "$fields -> ${response.body}")
        assertEquals(0, jdbcTemplate.queryForObject("SELECT count(*) FROM training_attempt WHERE id = ?", Int::class.java, id))
    }

    @Test
    fun `an attempt on a stored position takes its hash and side to move from the position`() {
        val position = positionRepository.save(com.chessprobe.domain.Position(hash = UUID.randomUUID().toString(), fen = WHITE_FEN))

        val row = accepted(post(""""positionId":"${position.id}","solved":true,"elapsedMs":20000"""))

        assertEquals(position.hash, row["position_hash"])
        assertEquals("WHITE", row["player_color"])
        assertEquals(true, row["solved"])
        assertEquals(20_000L, row["elapsed_ms"])
        rejected(""""positionId":"${position.id}","playerColor":"BLACK","solved":true""")
    }

    @Test
    fun `a typed-in attempt needs no position row and no timer, and writes no scheduling event`() {
        val events = "SELECT count(*) FROM puzzle_scheduling_event"
        val before = jdbcTemplate.queryForObject(events, Int::class.java)

        val row = accepted(post("""${typedIn()},"solved":false""", mode = "OFF"))

        assertEquals(GameParserService.generateHash(WHITE_FEN), row["position_hash"])
        assertEquals("OFF", row["mode"])
        assertEquals(null, row["elapsed_ms"])
        assertEquals(before, jdbcTemplate.queryForObject(events, Int::class.java))
    }

    @Test
    fun `the position must be given in exactly one valid form`() {
        rejected(""""solved":true""")
        rejected("""${typedIn()},"positionId":"${UUID.randomUUID()}","solved":true""")
        rejected(""""fen":"$WHITE_FEN","solved":true""")
        rejected("""${typedIn(color = "BOTH")},"solved":true""")
        rejected("""${typedIn(fen = "not a fen")},"solved":true""")
        rejected(""""positionId":"${UUID.randomUUID()}","solved":true""", HttpStatus.NOT_FOUND)
    }

    @Test
    fun `solved is required`() {
        rejected(typedIn())
        rejected("""${typedIn()},"solved":null""")
    }

    @Test
    fun `a signed-in user with no account records a typed-in attempt, counted for them only`() {
        val session = session()

        val row = accepted(post("""${typedIn()},"solved":true""", owner = session))

        assertEquals(session.principal.appUserId, row["app_user_id"])
        assertEquals(null, row["chess_account_id"])
        val counts = json(exchange("/api/puzzles/attempt-count?fen=$WHITE_FEN&playerColor=WHITE", owner = session))
        assertEquals(1, counts.path("solvedCount").asInt())
    }

    @Test
    fun `a signed-in attempt on a stored position still names an account`() {
        val position = positionRepository.save(com.chessprobe.domain.Position(hash = UUID.randomUUID().toString(), fen = WHITE_FEN))

        rejected(""""positionId":"${position.id}","solved":true""", owner = session())
    }

    @Test
    fun `expired, cancelled and hint-assisted attempts are never stored as solved`() {
        listOf("EXPIRED", "CANCELLED").forEach { outcome ->
            assertEquals(false, accepted(post("""${typedIn()},"solved":true""", outcome = outcome))["solved"], outcome)
        }

        val hinted = accepted(post("""${typedIn()},"solved":true,"hintUsed":true"""))

        assertEquals(false, hinted["solved"])
        assertEquals(true, hinted["hint_used"])
        assertEquals(false, accepted(post("""${typedIn()},"solved":true"""))["hint_used"])
    }

    @Test
    fun `move counters do not make a new position but side to move and en passant do`() {
        fun hash(
            fen: String,
            color: String = "WHITE",
        ) = accepted(post("""${typedIn(fen, color)},"solved":true"""))["position_hash"]
        val placement = "rnbqkbnr/ppp1p1pp/8/3pPp2/8/8/PPPP1PPP/RNBQKBNR"
        val base = hash("$placement w KQkq f6 0 3")

        assertEquals(base, hash("$placement w KQkq f6 11 40"))
        assertNotEquals(base, hash("$placement w KQkq - 0 3"))
        assertNotEquals(base, hash("$placement b KQkq - 0 3", "BLACK"))
    }

    @Test
    fun `a time over an hour is stored as an hour and a negative time is rejected`() {
        assertEquals(3_600_000L, accepted(post("""${typedIn()},"solved":true,"elapsedMs":21600000"""))["elapsed_ms"])
        rejected("""${typedIn()},"solved":true,"elapsedMs":-1""")
    }
}
