package com.chessprobe.integration.controller

import com.chessprobe.AbstractIntegrationTest
import com.chessprobe.domain.ChessAccount
import com.chessprobe.domain.EngineAnalysis
import com.chessprobe.domain.Game
import com.chessprobe.domain.MoveEvaluation
import com.chessprobe.domain.Position
import com.chessprobe.domain.PositionOccurrence
import com.chessprobe.domain.PuzzleSchedulingEvent
import com.chessprobe.domain.SchedulingEventType
import com.chessprobe.repository.EngineAnalysisRepository
import com.chessprobe.repository.GameRepository
import com.chessprobe.repository.PositionOccurrenceRepository
import com.chessprobe.repository.PositionRepository
import com.chessprobe.repository.PuzzleSchedulingEventRepository
import com.chessprobe.service.auth.IdentitySessionService
import com.chessprobe.service.auth.VerifiedIdentityClaims
import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Test
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.test.context.SpringBootTest
import org.springframework.boot.test.web.client.TestRestTemplate
import org.springframework.http.HttpEntity
import org.springframework.http.HttpHeaders
import org.springframework.http.HttpMethod
import org.springframework.test.context.ActiveProfiles
import java.time.Instant
import java.util.UUID
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/** PostgreSQL contract of the Exact-Position list and its occurrences (#899, #901, #902). */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
@ActiveProfiles("test")
class ExactPositionEvidenceIntegrationTest : AbstractIntegrationTest() {
    @Autowired
    private lateinit var restTemplate: TestRestTemplate

    @Autowired
    private lateinit var objectMapper: ObjectMapper

    @Autowired
    private lateinit var gameRepository: GameRepository

    @Autowired
    private lateinit var positionRepository: PositionRepository

    @Autowired
    private lateinit var positionOccurrenceRepository: PositionOccurrenceRepository

    @Autowired
    private lateinit var engineAnalysisRepository: EngineAnalysisRepository

    @Autowired
    private lateinit var puzzleSchedulingEventRepository: PuzzleSchedulingEventRepository

    @Autowired
    private lateinit var identitySessionService: IdentitySessionService

    private val accountIds = mutableListOf<UUID>()
    private val userIds = mutableListOf<UUID>()
    private val positions = mutableListOf<Position>()

    @AfterEach
    fun cleanUp() {
        accountIds.forEach { cleanTenantData(accountId = it) }
        userIds.forEach { cleanTenantData(userId = it) }
        positions.forEach { position ->
            engineAnalysisRepository.findByPositionId(position.id)?.let(engineAnalysisRepository::delete)
            positionRepository.delete(position)
        }
        accountIds.clear()
        userIds.clear()
        positions.clear()
    }

    // ── #899 cost order ───────────────────────────────────────────────────────

    @Test
    fun `orders by average loss then times reached then position id then colour`() {
        val account = account()
        val costly = position(losses = mapOf("a" to 2.0))
        val frequent = position(losses = mapOf("a" to 1.0))
        val tiedOne = position(losses = mapOf("a" to 1.0))
        val tiedTwo = position(losses = mapOf("a" to 1.0))
        repeat(5) { reach(account, costly, "a") }
        repeat(7) { reach(account, frequent, "a") }
        repeat(5) { reach(account, tiedOne, "a") }
        repeat(5) { reach(account, tiedTwo, "a") }
        repeat(5) { reach(account, tiedTwo, "a", color = "BLACK") }

        val tied =
            listOf(tiedOne.id to "WHITE", tiedTwo.id to "BLACK", tiedTwo.id to "WHITE")
                .sortedWith(compareBy<Pair<UUID, String>> { it.first.toString() }.thenBy { it.second })
        val expected = listOf(costly.id to "WHITE", frequent.id to "WHITE") + tied

        val actual = guestList(account, color = "BOTH").map { UUID.fromString(it["positionId"].asText()) to it["playerColor"].asText() }
        assertEquals(expected, actual)
    }

    @Test
    fun `order ignores sign-in and practice events and pages stay whole`() {
        val account = account()
        val session = session()
        val ranked =
            listOf(2.4, 1.9, 1.4, 0.9).map { loss ->
                position(losses = mapOf("a" to loss)).also { position -> repeat(5) { reach(account, position, "a") } }
            }
        val expected = ranked.map { it.id.toString() }

        assertEquals(expected, ids(guestList(account)))
        assertEquals(expected, ids(signedInList(account, session)))

        val firstPage = ids(signedInList(account, session, "&page=0&size=2"))
        SchedulingEventType.entries.forEach { type ->
            puzzleSchedulingEventRepository.save(
                PuzzleSchedulingEvent(
                    appUser = appUserRepository.findById(session.userId).orElseThrow(),
                    chessAccount = account,
                    position = ranked.first(),
                    playerColor = "WHITE",
                    eventType = type,
                    occurredAt = Instant.now(),
                ),
            )
            assertEquals(expected, ids(signedInList(account, session)), "order changed after $type")
        }
        val secondPage = ids(signedInList(account, session, "&page=1&size=2"))

        assertEquals(expected, firstPage + secondPage)
    }

    @Test
    fun `orders by the average loss reported at the chosen threshold after the filters`() {
        val account = account()
        val mixed = position(losses = mapOf("big" to 1.6, "small" to 0.9))
        val steady = position(losses = mapOf("a" to 1.55))
        val oneOff = position(losses = mapOf("a" to 9.0, "good" to 0.0))
        repeat(3) { reach(account, mixed, "big") }
        repeat(2) { reach(account, mixed, "small") }
        repeat(5) { reach(account, steady, "a") }
        reach(account, oneOff, "a")
        repeat(4) { reach(account, oneOff, "good") }

        val atMistake = guestList(account)
        assertEquals(listOf(steady.id.toString(), mixed.id.toString()), ids(atMistake))
        assertEquals(1.32, atMistake[1]["averageLoss"].asDouble(), 1e-9)

        val atBlunder = guestList(account, "&minEvalLoss=1.5")
        assertEquals(listOf(mixed.id.toString(), steady.id.toString()), ids(atBlunder))
        assertEquals(1.6, atBlunder[0]["averageLoss"].asDouble(), 1e-9)
    }

    // ── #901 occurrences ──────────────────────────────────────────────────────

    @Test
    fun `lists every occurrence newest first with its band, undated last`() {
        val account = account()
        val position = position(losses = mapOf("good" to 0.1, "inacc" to 0.5, "mist" to 1.0, "blun" to 2.0))
        val newest = Instant.parse("2026-05-05T00:00:00Z")
        reach(account, position, "good", playedAt = newest)
        reach(account, position, "inacc", playedAt = Instant.parse("2026-04-04T00:00:00Z"))
        reach(account, position, "mist", playedAt = Instant.parse("2026-03-03T00:00:00Z"))
        reach(account, position, "blun", playedAt = Instant.parse("2026-02-02T00:00:00Z"))
        reach(account, position, "mist", playedAt = Instant.parse("2026-01-01T00:00:00Z"))
        // Undated and imported after the newest dated game; "new" has no engine evaluation.
        val undatedA = reach(account, position, "new", playedAt = null)
        val undatedB = reach(account, position, "mist", playedAt = null)
        positionOccurrenceRepository.save(
            PositionOccurrence(
                game = undatedB.game,
                position = position,
                chessAccount = account,
                plyNumber = 9,
                movePlayed = "good",
                playerColor = "WHITE",
            ),
        )
        reach(account, position, "blun", color = "BLACK")

        val body = occurrences(account, position)
        val rows = body["occurrences"].toList()

        assertEquals(8, body["totalElements"].asInt())
        assertEquals(1, body["totalPages"].asInt())
        assertEquals(
            listOf("good", "inacc", "mist", "blun", "mist"),
            rows.take(5).map { it["movePlayed"].asText() },
        )
        val undated =
            listOf(undatedA.game.id.toString() to 1, undatedB.game.id.toString() to 1, undatedB.game.id.toString() to 9)
        assertEquals(
            undated.sortedWith(compareBy<Pair<String, Int>> { it.first }.thenBy { it.second }),
            rows.drop(5).map { it["gameId"].asText() to it["plyNumber"].asInt() },
        )
        assertEquals(
            listOf("NO_CONCERN", "INACCURACY", "MISTAKE", "BLUNDER"),
            rows.take(4).map { it["severity"].asText() },
        )
        val unevaluated = rows.single { it["movePlayed"].asText() == "new" }
        assertEquals("UNEVALUATED", unevaluated["severity"].asText())
        assertTrue(unevaluated["evalLoss"].isNull)
        assertTrue(unevaluated["playedAt"].isNull)
        assertEquals(false, unevaluated["gameAnalysed"].asBoolean())
        val first = rows.first()
        assertEquals(newest.toString(), first["playedAt"].asText())
        assertEquals(0.1, first["evalLoss"].asDouble(), 1e-9)
        assertEquals("OPENING", first["phase"].asText())
        assertEquals("blitz", first["timeControl"].asText())
        assertEquals(1, first["plyNumber"].asInt())
        assertTrue(first["platformGameId"].asText().isNotBlank())
        assertEquals(true, first["gameAnalysed"].asBoolean())

        assertCardAndPagesAgree(account, position, rows, newest)
    }

    private fun assertCardAndPagesAgree(
        account: ChessAccount,
        position: Position,
        rows: List<JsonNode>,
        newest: Instant,
    ) {
        val weakness = guestList(account).single()
        assertEquals(8, weakness["timesReached"].asInt())
        assertEquals(newest.toString(), weakness["lastSeenAt"].asText())
        assertEquals("BLUNDER", weakness["headlineBand"].asText())
        assertEquals(8, weakness["phaseStats"]["OPENING"]["timesReached"].asInt())
        assertEquals(8, weakness["timeControlStats"]["BLITZ"]["timesReached"].asInt())

        val paged = (0..3).flatMap { occurrences(account, position, "&page=$it&size=2")["occurrences"].toList() }
        assertEquals(rows, paged)
        assertEquals(true, occurrences(account, position, "&page=2&size=2")["hasNext"].asBoolean())
        assertEquals(false, occurrences(account, position, "&page=3&size=2")["hasNext"].asBoolean())
    }

    @Test
    fun `an unevaluated occurrence counts as reached without changing priority`() {
        val account = account()
        val position = position(losses = mapOf("a" to 1.0))
        repeat(5) { reach(account, position, "a") }
        val before = guestList(account).single()

        reach(account, position, "new")
        val after = guestList(account).single()

        assertEquals(6, after["timesReached"].asInt())
        assertEquals(500.0 / 6, after["mistakeRate"].asDouble(), 0.01)
        assertEquals(before["priority"].asDouble(), after["priority"].asDouble(), 1e-9)
    }

    @Test
    fun `a game with another unevaluated move is not analysed`() {
        val account = account()
        val listed = position(losses = mapOf("a" to 1.0))
        val other = position(losses = mapOf("a" to 1.0))
        val occurrence = reach(account, listed, "a")
        positionOccurrenceRepository.save(
            PositionOccurrence(
                game = occurrence.game,
                position = other,
                chessAccount = account,
                plyNumber = 3,
                movePlayed = "unseen",
                playerColor = "WHITE",
            ),
        )

        assertEquals(false, occurrences(account, listed)["occurrences"][0]["gameAnalysed"].asBoolean())
    }

    @Test
    fun `last seen is null without a dated game and headline band is the worst counted band`() {
        val account = account()
        val inaccurate = position(losses = mapOf("a" to 0.5))
        val mistaken = position(losses = mapOf("a" to 1.0))
        val fine = position(losses = mapOf("a" to 0.1))
        repeat(5) { reach(account, inaccurate, "a", playedAt = null) }
        repeat(5) { reach(account, mistaken, "a") }
        repeat(5) { reach(account, fine, "a") }

        val byId = guestList(account, "&minEvalLoss=0.05").associateBy { it["positionId"].asText() }

        assertEquals("INACCURACY", byId.getValue(inaccurate.id.toString())["headlineBand"].asText())
        assertEquals("MISTAKE", byId.getValue(mistaken.id.toString())["headlineBand"].asText())
        assertTrue(byId.getValue(fine.id.toString())["headlineBand"].isNull)
        assertTrue(byId.getValue(inaccurate.id.toString())["lastSeenAt"].isNull)
    }

    @Test
    fun `selects the account exactly as the weaknesses endpoint does`() {
        val account = account()
        val position = position(losses = mapOf("a" to 1.0))
        repeat(5) { reach(account, position, "a") }
        val session = session()
        val username = "platform=CHESS_COM&username=${account.username}"
        val cases =
            listOf(
                "accountId=${account.id}" to session,
                "accountId=${account.id}" to null,
                username to null,
                username to session,
                "accountId=${UUID.randomUUID()}" to session,
                "accountId=${UUID.randomUUID()}" to null,
                "platform=CHESS_COM&username=nobody-${UUID.randomUUID()}" to null,
                "platform=CHESS_COM" to null,
            )

        val statuses =
            cases.map { (selector, caller) ->
                val list = status("/api/positions/weaknesses?$selector&playerColor=WHITE", caller)
                assertEquals(list, status("/api/positions/${position.id}/occurrences?$selector&playerColor=WHITE", caller), selector)
                list
            }

        assertEquals(listOf(200, 401, 200, 400, 404, 404, 404), statuses.take(7))
    }

    @Test
    fun `rejects bad occurrence parameters and answers an unknown position with an empty page`() {
        val account = account()
        val position = position(losses = mapOf("a" to 1.0))
        reach(account, position, "a")
        val base = "/api/positions/${position.id}/occurrences?platform=CHESS_COM&username=${account.username}"

        listOf(
            "&playerColor=BOTH",
            "",
            "&playerColor=WHITE&page=-1",
            "&playerColor=WHITE&size=0",
            "&playerColor=WHITE&size=101",
            "&playerColor=WHITE&phase=LATE",
            "&playerColor=WHITE&timeControl=DAILY",
        ).forEach { assertEquals(400, status(base + it, null), it) }

        val unknown =
            json("/api/positions/${UUID.randomUUID()}/occurrences?platform=CHESS_COM&username=${account.username}&playerColor=WHITE")
        assertEquals(0, unknown["totalElements"].asInt())
        assertEquals(0, unknown["occurrences"].size())
    }

    // ── #902 phase and speed together ─────────────────────────────────────────

    private data class Card(
        val query: String,
        val reached: Int,
        val mistakes: Int,
        val averageLoss: Double,
        val moves: Set<String>,
        val speeds: Set<String>,
        val phases: Set<String>,
        val band: String,
        val lastSeenAt: Instant,
    )

    private val openingBlitzAt = Instant.parse("2026-03-03T00:00:00Z")
    private val rapidAt = openingBlitzAt.plusSeconds(60)
    private val lateAt = openingBlitzAt.plusSeconds(120)

    // One FEN: ply 1 is OPENING, ply 41 is MIDDLEGAME. The two daily games are older than all the others.
    private fun mixedHistory(account: ChessAccount): Position {
        val position = position(losses = mapOf("blitz" to 1.0, "rapid" to 2.0, "late" to 3.0, "good" to 0.0))
        repeat(5) { reach(account, position, "blitz", playedAt = openingBlitzAt) }
        repeat(5) { reach(account, position, "good", playedAt = openingBlitzAt.minusSeconds(60)) }
        repeat(6) { reach(account, position, "rapid", timeControl = "rapid", playedAt = rapidAt) }
        repeat(7) { reach(account, position, "late", ply = 41, playedAt = lateAt) }
        repeat(2) { reach(account, position, "blitz", timeControl = "daily") }
        return position
    }

    @Test
    fun `computes every statistic over the chosen phase and speed`() {
        val account = account()
        val position = mixedHistory(account)
        val opening = setOf("OPENING")
        val middlegame = setOf("MIDDLEGAME")
        val blitz = setOf("BLITZ")
        val rapid = setOf("RAPID")

        listOf(
            Card("&phase=OPENING&timeControl=BLITZ", 10, 5, 1.0, setOf("blitz"), blitz, opening, "MISTAKE", openingBlitzAt),
            Card("&phase=OPENING&timeControl=RAPID", 6, 6, 2.0, setOf("rapid"), rapid, opening, "BLUNDER", rapidAt),
            Card("&phase=MIDDLEGAME&timeControl=BLITZ", 7, 7, 3.0, setOf("late"), blitz, middlegame, "BLUNDER", lateAt),
            Card("&phase=OPENING", 18, 13, 19.0 / 13, setOf("blitz", "rapid"), blitz + rapid, opening, "BLUNDER", rapidAt),
            Card("&timeControl=BLITZ", 17, 12, 26.0 / 12, setOf("blitz", "late"), blitz, opening + middlegame, "BLUNDER", lateAt),
            Card("&timeControl=RAPID", 6, 6, 2.0, setOf("rapid"), rapid, opening, "BLUNDER", rapidAt),
            Card("&phase=MIDDLEGAME", 7, 7, 3.0, setOf("late"), blitz, middlegame, "BLUNDER", lateAt),
        ).forEach { assertCard(account, position, it) }
    }

    private fun assertCard(
        account: ChessAccount,
        position: Position,
        expected: Card,
    ) {
        val query = expected.query
        val weakness = guestList(account, query).single()
        assertEquals(expected.reached, weakness["timesReached"].asInt(), query)
        assertEquals(expected.mistakes, weakness["mistakeCount"].asInt(), query)
        assertEquals(expected.averageLoss, weakness["averageLoss"].asDouble(), 1e-9, query)
        assertEquals(expected.moves, weakness["movesPlayed"].map { it["move"].asText() }.toSet(), query)
        assertEquals(expected.band, weakness["headlineBand"].asText(), query)
        assertEquals(expected.lastSeenAt.toString(), weakness["lastSeenAt"].asText(), query)
        listOf("candidateGames", "eligibleGames", "wins").forEach {
            assertEquals(expected.reached, weakness["practicalEvidence"][it].asInt(), "$query $it")
        }
        assertBreakdowns(weakness, expected)
        assertEquals(expected.reached, occurrences(account, position, query)["totalElements"].asInt(), query)
    }

    private fun assertBreakdowns(
        weakness: JsonNode,
        expected: Card,
    ) {
        val query = expected.query
        assertEquals(expected.speeds, weakness["timeControlStats"].fieldNames().asSequence().toSet(), query)
        assertEquals(expected.phases, weakness["phaseStats"].fieldNames().asSequence().toSet(), query)
        assertEquals(expected.reached, weakness["phaseStats"].sumOf { it["timesReached"].asInt() }, query)
        // The two daily games are in the Opening and have no speed entry.
        val daily = if ("timeControl" in query || "MIDDLEGAME" in query) 0 else 2
        assertEquals(expected.reached - daily, weakness["timeControlStats"].sumOf { it["timesReached"].asInt() }, query)
    }

    @Test
    fun `lists nothing without a match and does not filter daily games into a speed`() {
        val account = account()
        val position = mixedHistory(account)

        assertEquals(25, guestList(account).single()["timesReached"].asInt())
        assertTrue(guestList(account, "&phase=ENDGAME").isEmpty())
        assertTrue(guestList(account, "&timeControl=BULLET").isEmpty())
        // Each filter matches something on its own, but no occurrence matches both.
        assertTrue(guestList(account, "&phase=MIDDLEGAME&timeControl=RAPID").isEmpty())
        assertEquals(0, occurrences(account, position, "&phase=MIDDLEGAME&timeControl=RAPID")["totalElements"].asInt())
        assertEquals(400, status(listUrl(account, "&phase=LATE"), null))
        assertEquals(400, status(listUrl(account, "&timeControl=DAILY"), null))
    }

    @Test
    fun `applies the minimums and the order to the filtered occurrences`() {
        val account = account()
        val worstOverall = position(losses = mapOf("big" to 5.0, "small" to 1.0))
        val worstInBlitz = position(losses = mapOf("a" to 2.0))
        val fewMistakesInBlitz = position(losses = mapOf("a" to 4.0, "good" to 0.0))
        val fewVisitsInBlitz = position(losses = mapOf("a" to 4.0))
        repeat(5) { reach(account, worstOverall, "big", timeControl = "rapid") }
        repeat(5) { reach(account, worstOverall, "small") }
        repeat(5) { reach(account, worstInBlitz, "a") }
        reach(account, fewMistakesInBlitz, "a")
        repeat(4) { reach(account, fewMistakesInBlitz, "good") }
        repeat(5) { reach(account, fewMistakesInBlitz, "a", timeControl = "rapid") }
        repeat(4) { reach(account, fewVisitsInBlitz, "a") }
        repeat(2) { reach(account, fewVisitsInBlitz, "a", timeControl = "rapid") }

        assertEquals(4, guestList(account).size)
        assertEquals(
            listOf(worstInBlitz.id.toString(), worstOverall.id.toString()),
            ids(guestList(account, "&timeControl=BLITZ")),
        )
    }

    // ── helpers ───────────────────────────────────────────────────────────────

    private data class Session(
        val secret: String,
        val userId: UUID,
    )

    private fun session(): Session {
        val subject = "exact-position-${UUID.randomUUID()}"
        val session =
            identitySessionService.establishSession(
                VerifiedIdentityClaims(
                    issuer = "exact-position-integration",
                    subject = subject,
                    emailSnapshot = "$subject@example.test",
                    emailVerified = true,
                ),
                devPrincipal = false,
            )
        userIds += session.principal.appUserId
        return Session(session.rawSecret, session.principal.appUserId)
    }

    private fun account(): ChessAccount = createTestAccount().also { accountIds += it.id }

    private fun position(losses: Map<String, Double>): Position {
        val position =
            positionRepository.save(
                Position(
                    hash = "exact-position-${UUID.randomUUID()}",
                    fen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
                ),
            )
        positions += position
        val analysis =
            EngineAnalysis(position = position, depth = 16, baselineEvalCp = 0, bestMove = "best", bestMoveEvalCp = 0)
        losses.forEach { (move, loss) ->
            analysis.moveEvaluations.add(
                MoveEvaluation(engineAnalysis = analysis, move = move, evalCp = 0, evalLossFromBest = loss),
            )
        }
        engineAnalysisRepository.save(analysis)
        return position
    }

    private fun reach(
        account: ChessAccount,
        position: Position,
        move: String,
        color: String = "WHITE",
        ply: Int = 1,
        timeControl: String = "blitz",
        playedAt: Instant? = Instant.parse("2026-01-15T00:00:00Z"),
    ): PositionOccurrence {
        val game =
            gameRepository.save(
                Game(
                    chessAccount = account,
                    platformGameId = UUID.randomUUID().toString(),
                    pgn = "[White \"${account.username}\"]\n[Black \"opponent\"]\n[Result \"1-0\"]\n\n1. e4",
                    result = "win",
                    whiteUsername = account.username,
                    blackUsername = "opponent",
                    timeControl = timeControl,
                    playedAt = playedAt,
                ),
            )
        return positionOccurrenceRepository.save(
            PositionOccurrence(
                game = game,
                position = position,
                chessAccount = account,
                plyNumber = ply,
                movePlayed = move,
                playerColor = color,
            ),
        )
    }

    private fun listUrl(
        account: ChessAccount,
        extra: String = "",
        color: String = "WHITE",
    ): String = "/api/positions/weaknesses?platform=CHESS_COM&username=${account.username}&playerColor=$color$extra"

    private fun guestList(
        account: ChessAccount,
        extra: String = "",
        color: String = "WHITE",
    ): List<JsonNode> = json(listUrl(account, extra, color)).toList()

    private fun signedInList(
        account: ChessAccount,
        session: Session,
        extra: String = "",
    ): List<JsonNode> = json("/api/positions/weaknesses?accountId=${account.id}&playerColor=WHITE$extra", session).toList()

    private fun occurrences(
        account: ChessAccount,
        position: Position,
        extra: String = "",
    ): JsonNode =
        json(
            "/api/positions/${position.id}/occurrences?platform=CHESS_COM&username=${account.username}&playerColor=WHITE$extra",
        )

    private fun ids(weaknesses: List<JsonNode>): List<String> = weaknesses.map { it["positionId"].asText() }

    private fun exchange(
        path: String,
        session: Session?,
    ) = restTemplate.exchange(
        path,
        HttpMethod.GET,
        HttpEntity<Void>(
            HttpHeaders().apply { session?.let { add(HttpHeaders.COOKIE, "CHESSPROBE_SESSION=${it.secret}") } },
        ),
        String::class.java,
    )

    private fun status(
        path: String,
        session: Session?,
    ): Int = exchange(path, session).statusCode.value()

    private fun json(
        path: String,
        session: Session? = null,
    ): JsonNode {
        val response = exchange(path, session)
        assertEquals(200, response.statusCode.value(), response.body)
        return objectMapper.readTree(response.body)
    }
}
