package com.chessprobe.integration.controller

import com.chessprobe.domain.ChessAccount
import com.chessprobe.domain.Platform
import com.chessprobe.domain.PlayerColor
import com.chessprobe.domain.Position
import com.chessprobe.domain.PositionOccurrence
import com.chessprobe.domain.PuzzleSchedulingEvent
import com.chessprobe.domain.SchedulingEventType
import com.chessprobe.domain.TimeControl
import com.chessprobe.domain.clustering.ClusterType
import com.chessprobe.domain.clustering.PositionClusterSnapshotStatus
import com.chessprobe.dto.ImportGamesRequest
import com.chessprobe.repository.PuzzleSchedulingEventRepository
import com.chessprobe.service.MonthImportCoordinator
import com.fasterxml.jackson.databind.JsonNode
import org.junit.jupiter.api.Test
import org.junit.jupiter.params.ParameterizedTest
import org.junit.jupiter.params.provider.CsvSource
import org.mockito.kotlin.whenever
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.http.HttpStatus
import java.time.Instant
import java.util.UUID
import kotlin.test.assertEquals
import kotlin.test.assertTrue

private val SOLVED_AT: Instant = Instant.parse("2026-06-01T00:00:00Z")
private val LOSSES = mapOf("good" to 0.0, "inac" to 0.5, "mist" to 1.0, "blun" to 2.0)

/** `GET /api/progress/positions` (#904) and `GET /api/progress/weaknesses` (#903) against PostgreSQL. */
class PracticeProgressIntegrationTest : RecurringWeaknessApiFixture() {
    @Autowired
    private lateinit var events: PuzzleSchedulingEventRepository

    @Autowired
    private lateinit var monthImportCoordinator: MonthImportCoordinator

    private var sequence = 0

    private fun analysed(losses: Map<String, Double> = LOSSES): Position = position().also { analysis(it, losses) }

    /** One game per move, [days] after (or before, when negative) the solve; `null` days means undated. */
    private fun play(
        account: ChessAccount,
        position: Position,
        days: Int?,
        vararg moves: String,
        color: String = "WHITE",
    ): List<PositionOccurrence> =
        moves.map {
            val playedAt = days?.let { d -> SOLVED_AT.plusSeconds(d * 86_400L + sequence++) }
            occurrence(game(account, playedAt = playedAt), position, move = it, color = color)
        }

    private fun solve(
        owner: Owner,
        position: Position,
        color: String = "WHITE",
        at: Instant = SOLVED_AT,
    ) {
        events.save(
            PuzzleSchedulingEvent(
                appUser = appUserRepository.findById(owner.session.principal.appUserId).orElseThrow(),
                chessAccount = owner.account,
                position = position,
                playerColor = color,
                eventType = SchedulingEventType.SOLVED,
                occurredAt = at,
            ),
        )
    }

    private fun read(
        owner: Owner,
        path: String,
        query: String = "",
    ): JsonNode = json(exchange("/api/progress/$path?accountId=${owner.account.id}$query", owner = owner.session))

    private fun exactRows(owner: Owner): List<JsonNode> = read(owner, "positions").path("positions").toList()

    private fun clusterRows(owner: Owner): List<JsonNode> = read(owner, "weaknesses").toList()

    private fun JsonNode.number(field: String): Double? = get(field).takeUnless { it.isNull }?.asDouble()

    private fun JsonNode.text(field: String): String = path(field).asText()

    @Test
    fun `only practised positions are listed, in the colour practised, as a page`() {
        val owner = owner()
        val practised = analysed()
        val unpractised = analysed()
        play(owner.account, practised, -1, "blun", "good")
        play(owner.account, practised, -1, "blun", color = "BLACK")
        play(owner.account, unpractised, -1, "blun")
        solve(owner, practised)

        val page = read(owner, "positions")

        assertEquals(
            setOf("page", "size", "totalElements", "totalPages", "hasNext", "positions"),
            page.fieldNames().asSequence().toSet(),
        )
        val row = page.path("positions").single()
        assertEquals(practised.id.toString(), row.text("positionId"))
        assertEquals("WHITE", row.text("playerColor"))
        assertEquals(practised.fen, row.text("fen"))
        assertEquals("BLUNDER", row.text("headlineBand"))
        assertEquals(50.0, row.number("rateBefore"))
        assertEquals(null, row.number("rateNow"))
        assertEquals("INSUFFICIENT_DATA", row.text("trend"))
        assertEquals(2, row.path("gamesBefore").asInt())
        assertEquals(0, row.path("gamesAfter").asInt())
    }

    @Test
    fun `every row equals the per-position endpoint at its headline band`() {
        val owner = owner()
        val blunders = analysed()
        val mistakes = analysed()
        val unevaluated = analysed(emptyMap())
        play(owner.account, blunders, -2, "blun", "good", "unknown")
        play(owner.account, blunders, 2, "mist", "blun")
        play(owner.account, blunders, null, "blun")
        // Played exactly at the solve time, and the same game reaching the position twice.
        val atSolve = game(owner.account, playedAt = SOLVED_AT)
        occurrence(atSolve, blunders, ply = 1, move = "blun")
        occurrence(atSolve, blunders, ply = 5, move = "good")
        play(owner.account, blunders, -1, "mist", color = "BLACK")
        play(owner.account, blunders, 1, "good", color = "BLACK")
        play(owner.account, mistakes, -1, "mist", "inac")
        play(owner.account, mistakes, 1, "inac")
        play(owner.account, unevaluated, -1, "good")
        solve(owner, blunders)
        solve(owner, blunders, at = SOLVED_AT.plusSeconds(10 * 86_400))
        solve(owner, blunders, color = "BLACK")
        solve(owner, mistakes)
        solve(owner, unevaluated)

        val rows = exactRows(owner)

        assertEquals(4, rows.size)
        rows.forEach { row ->
            val threshold =
                mapOf("INACCURACY" to 0.30, "MISTAKE" to 0.80, "BLUNDER" to 1.50).getValue(row.text("headlineBand"))
            val single =
                json(
                    exchange(
                        "/api/positions/${row.text("positionId")}/progress?accountId=${owner.account.id}" +
                            "&playerColor=${row.text("playerColor")}&minEvalLoss=$threshold",
                        owner = owner.session,
                    ),
                )
            val latest = single.path("points").lastOrNull()
            assertEquals(single.path("baseline").number("mistakeRate"), row.number("rateBefore"), row.toString())
            assertEquals(latest?.number("mistakeRate"), row.number("rateNow"), row.toString())
            assertEquals(single.number("mistakeRateChange"), row.number("change"), row.toString())
            assertEquals(single.path("excludedUndatedEncounters").asInt(), row.path("undatedExcluded").asInt())
        }
        val repeated = rows.single { it.text("positionId") == blunders.id.toString() && it.text("playerColor") == "WHITE" }
        assertEquals(3, repeated.path("gamesBefore").asInt())
    }

    @ParameterizedTest
    @CsvSource("0.5, INACCURACY", "0.79, INACCURACY", "0.8, MISTAKE", "1.49, MISTAKE", "1.5, BLUNDER")
    fun `the headline band of both lists is the most severe loss reached`(
        loss: Double,
        band: String,
    ) {
        val owner = owner()
        val position = analysed(mapOf("move" to loss))
        play(owner.account, position, -1, "move")
        play(owner.account, position, 1, "move")
        cluster(snapshot(owner.account), listOf(position))
        solve(owner, position)

        assertEquals(band, exactRows(owner).single().text("headlineBand"))
        val row = clusterRows(owner).single()
        assertEquals(band, row.text("headlineBand"))
        assertEquals(100.0, row.number("rateNow"))
    }

    @Test
    fun `exact positions are ordered by size of change then id and paged without repeats`() {
        val owner = owner()

        fun practised(vararg after: String): Position =
            analysed().also {
                play(owner.account, it, -1, "blun", "good")
                play(owner.account, it, 1, *after)
                solve(owner, it)
            }
        val unchanged = practised("blun", "good")
        val tied = listOf(practised("good"), practised("blun")).map { it.id.toString() }.sorted()
        val unmeasured = analysed().also { solve(owner, it) }

        val ids = (0..2).flatMap { read(owner, "positions", "&page=$it&size=2").path("positions").map { r -> r.text("positionId") } }

        assertEquals(tied + unchanged.id.toString() + unmeasured.id.toString(), ids)
        val first = read(owner, "positions", "&size=2")
        assertEquals(4, first.path("totalElements").asInt())
        assertEquals(2, first.path("totalPages").asInt())
        assertTrue(first.path("hasNext").asBoolean())
        assertEquals(
            HttpStatus.BAD_REQUEST,
            exchange("/api/progress/positions?accountId=${owner.account.id}&size=0", owner = owner.session).statusCode,
        )
    }

    @Test
    fun `the exact position query count does not grow with the number of positions`() {
        val owner = owner()

        fun practise() {
            val position = analysed()
            play(owner.account, position, -1, "blun")
            solve(owner, position)
        }

        fun statements(): Int {
            RequestThreadStatementCounter.count.set(0)
            exactRows(owner)
            return RequestThreadStatementCounter.count.get()
        }
        practise()
        val one = statements()
        repeat(5) { practise() }

        assertEquals(one, statements())
    }

    @Test
    fun `import stores the outcome from White's side and the win rate follows the colour played`() {
        val owner = owner()
        val me = owner.account.username

        fun raw(
            white: String,
            black: String,
            whiteResult: String,
        ): Map<String, Any> =
            mapOf(
                "rules" to "chess",
                "time_class" to "rapid",
                "url" to "https://www.chess.com/game/live/${UUID.randomUUID()}",
                "end_time" to SOLVED_AT.epochSecond - 100,
                "pgn" to "[Event \"Live Chess\"]\n[White \"$white\"]\n[Black \"$black\"]\n\n1. e4 e5 2. Nf3 Nc6 *",
                "white" to mapOf("username" to white, "result" to whiteResult),
                "black" to mapOf("username" to black),
            )
        val asWhite = listOf("win", "win", "agreed", "somethingnew").map { raw(me, "opponent", it) }
        val asBlack = listOf("resigned", "resigned", "agreed", "somethingnew").map { raw("opponent", me, it) }
        val games = asWhite + asBlack
        whenever(chessComClient.fetchMonthlyGames("archive")).thenReturn(games)

        monthImportCoordinator.importMonth(
            account = owner.account,
            initiatingUser = null,
            archiveUrl = "archive",
            yearMonth = "2026-05",
            isPastMonth = true,
            request = ImportGamesRequest(platform = Platform.CHESS_COM, username = me, timeControls = listOf(TimeControl.RAPID)),
        )

        // Always White's side: the games played as Black were lost by White, so Black won them.
        assertEquals(
            listOf("WIN", "WIN", "DRAW", null, "LOSS", "LOSS", "DRAW", null),
            games.map {
                jdbcTemplate
                    .queryForList(
                        "SELECT white_outcome FROM game WHERE chess_account_id = ? AND platform_game_id = ?",
                        String::class.java,
                        owner.account.id,
                        it["url"],
                    ).single()
            },
        )
        PlayerColor.entries.filter { it != PlayerColor.BOTH }.forEach { color ->
            val positionId =
                jdbcTemplate
                    .queryForList(
                        "SELECT DISTINCT position_id FROM position_occurrence WHERE chess_account_id = ? AND move_played = ?",
                        UUID::class.java,
                        owner.account.id,
                        if (color == PlayerColor.WHITE) "Nf3" else "e5",
                    ).single()
            val progress =
                json(
                    exchange(
                        "/api/positions/$positionId/progress?accountId=${owner.account.id}&playerColor=$color&minEvalLoss=0.3",
                        owner = owner.session,
                    ),
                )
            // Two wins, one draw and one unknown result for each colour.
            assertEquals(50.0, progress.path("baseline").number("winRate"))
        }
    }

    @Test
    fun `clusters are ranked by cost and ordered by size of change with their games`() {
        val owner = owner()
        val improving = analysed()
        val worse = analysed()
        val unchangeable = analysed()
        play(owner.account, improving, -1, "blun", "blun", "good", "good", "good")
        play(owner.account, improving, 1, "blun", "good", "good", "good", "good")
        play(owner.account, worse, -1, "mist", "good", "good", "good", "good")
        play(owner.account, worse, 1, "mist", "mist", "good", "good", "good")
        play(owner.account, unchangeable, -1, "good", "good")
        play(owner.account, unchangeable, 1, "good")
        val snapshot = snapshot(owner.account)
        val clusters = listOf(improving, worse, unchangeable).mapIndexed { i, p -> cluster(snapshot, listOf(p), index = i) }
        listOf(improving, worse, unchangeable).forEach { solve(owner, it) }

        val rows = clusterRows(owner)

        assertEquals(listOf(clusters[1], clusters[0], clusters[2]).map { it.id.toString() }, rows.map { it.text("clusterId") })
        assertEquals(listOf(2, 1, 3), rows.map { it.path("rank").asInt() })
        assertEquals(listOf("WORSE", "IMPROVING", "INSUFFICIENT_DATA"), rows.map { it.text("trend") })
        assertEquals(listOf(100.0, -50.0, null), rows.map { it.number("change") })
        assertEquals(40.0, rows[1].number("rateBefore"))
        assertEquals(20.0, rows[1].number("rateNow"))
        assertEquals(5, rows[1].path("gamesBefore").asInt())
        assertEquals(5, rows[1].path("gamesAfter").asInt())
        assertEquals("STRUCTURAL", rows[1].text("clusterType"))
    }

    @Test
    fun `a rebuild keeps the practice and computes both periods over the new members`() {
        val owner = owner()
        val practised = analysed()
        val added = analysed()
        play(owner.account, practised, -1, "blun", "good")
        play(owner.account, practised, 1, "good")
        play(owner.account, added, -1, "good", "good")
        play(owner.account, added, 1, "blun")
        val first = snapshot(owner.account)
        val old = cluster(first, listOf(practised))
        solve(owner, practised)
        assertEquals(50.0, clusterRows(owner).single().number("rateBefore"))
        snapshotRepository.save(first.apply { status = PositionClusterSnapshotStatus.SUPERSEDED })
        val rebuilt = cluster(snapshot(owner.account), listOf(practised, added))

        val row = clusterRows(owner).single()

        assertEquals(rebuilt.id.toString(), row.text("clusterId"))
        assertEquals(25.0, row.number("rateBefore"))
        assertEquals(50.0, row.number("rateNow"))
        val detail = read(owner, "weaknesses/${rebuilt.id}")
        assertEquals(SOLVED_AT, Instant.parse(detail.path("points")[0].text("startedAt")))
        assertEquals(
            HttpStatus.NOT_FOUND,
            exchange("/api/progress/weaknesses/${old.id}?accountId=${owner.account.id}", owner = owner.session).statusCode,
        )
        snapshotRepository.findAllByAccountIdAndStatus(owner.account.id, PositionClusterSnapshotStatus.ACTIVE).forEach {
            snapshotRepository.save(it.apply { status = PositionClusterSnapshotStatus.SUPERSEDED })
        }
        cluster(snapshot(owner.account), listOf(practised))
        val shrunk = clusterRows(owner).single()
        assertEquals(50.0, shrunk.number("rateBefore"))
        assertEquals(0.0, shrunk.number("rateNow"))
    }

    @Test
    fun `unevaluated occurrences are counted but left out of the rates`() {
        val owner = owner()
        val partly = analysed()
        val none = analysed(emptyMap())
        play(owner.account, partly, -1, "blun", "good", *Array(5) { "unknown" })
        play(owner.account, partly, 1, "good", *Array(4) { "unknown" })
        play(owner.account, none, -1, "good", "good")
        val snapshot = snapshot(owner.account)
        val partlyCluster = cluster(snapshot, listOf(partly))
        cluster(snapshot, listOf(none), index = 1)
        solve(owner, partly)
        solve(owner, none)

        val (evaluated, unevaluated) = clusterRows(owner).partition { it.text("clusterId") == partlyCluster.id.toString() }

        assertEquals(3, evaluated.single().path("evaluatedOccurrences").asInt())
        assertEquals(9, evaluated.single().path("unevaluatedOccurrences").asInt())
        assertEquals(50.0, evaluated.single().number("rateBefore"))
        assertEquals(0.0, evaluated.single().number("rateNow"))
        assertEquals(1, evaluated.single().path("gamesAfter").asInt())
        val empty = unevaluated.single()
        listOf("headlineBand", "rateBefore", "rateNow", "change").forEach { assertTrue(empty.get(it).isNull, it) }
        assertEquals("INSUFFICIENT_DATA", empty.text("trend"))
    }

    @Test
    fun `the detail reports the baseline and one point per solve`() {
        val owner = owner()
        val position = analysed()
        play(owner.account, position, -1, "inac", "mist", "blun", "good", "unknown")
        play(owner.account, position, 1, "good")
        play(owner.account, position, null, "blun")
        val cluster = cluster(snapshot(owner.account), listOf(position))
        val path = "weaknesses/${cluster.id}"
        assertEquals("NO_CHECKPOINT", read(owner, path).text("currentIntervalState"))
        solve(owner, position)
        assertEquals("MEASURED_OPEN", read(owner, path).text("currentIntervalState"))
        solve(owner, position, at = SOLVED_AT.plusSeconds(5 * 86_400))

        val detail = read(owner, path)

        val baseline = detail.path("baseline")
        listOf("inaccuracyRate", "mistakeRate", "blunderRate", "playedWellRate").forEach { assertEquals(25.0, baseline.number(it)) }
        assertEquals(4, baseline.path("evaluatedOccurrences").asInt())
        assertEquals(4, baseline.path("games").asInt())
        assertEquals(2, detail.path("points").size())
        assertEquals(SOLVED_AT, Instant.parse(detail.path("points")[0].text("startedAt")))
        assertEquals(100.0, detail.path("points")[0].number("playedWellRate"))
        assertEquals(null, detail.path("points")[1].number("playedWellRate"))
        assertEquals("OPEN_AWAITING_EVIDENCE", detail.text("currentIntervalState"))
        assertEquals(1, detail.path("undatedExcluded").asInt())
        assertEquals(
            HttpStatus.NOT_FOUND,
            exchange("/api/progress/weaknesses/${UUID.randomUUID()}?accountId=${owner.account.id}", owner = owner.session).statusCode,
        )
    }

    @Test
    fun `a position in two clusters counts once in each`() {
        val owner = owner()
        val shared = analysed()
        play(owner.account, shared, -1, "blun", "good")
        play(owner.account, shared, 1, "good")
        cluster(snapshot(owner.account, ClusterType.STRUCTURAL), listOf(shared))
        cluster(snapshot(owner.account, ClusterType.DYNAMIC), listOf(shared))
        solve(owner, shared)

        val rows = clusterRows(owner)

        assertEquals(listOf("STRUCTURAL", "DYNAMIC"), rows.map { it.text("clusterType") })
        rows.forEach { assertEquals(3, it.path("evaluatedOccurrences").asInt()) }
    }

    @Test
    fun `solving as one colour is not practice for the other`() {
        val owner = owner()
        val white = analysed()
        val black = analysed()
        play(owner.account, white, -1, "blun", "good")
        play(owner.account, white, 1, "good")
        play(owner.account, black, 1, "blun", "blun", color = "BLACK")
        val snapshot = snapshot(owner.account)
        cluster(snapshot, listOf(white, black))
        solve(owner, white)

        val row = clusterRows(owner).single()

        // The Black blunders played after the White solve stay in the baseline: 3 of 4 before, 0 of 1 after.
        assertEquals(75.0, row.number("rateBefore"))
        assertEquals(0.0, row.number("rateNow"))
        assertEquals(listOf("WHITE"), exactRows(owner).map { it.text("playerColor") })
    }

    @Test
    fun `a cluster solved only in a colour it was never played in has a row without practice`() {
        val owner = owner()
        val black = analysed()
        play(owner.account, black, -1, "blun", "good", color = "BLACK")
        play(owner.account, black, 1, "blun", color = "BLACK")
        cluster(snapshot(owner.account), listOf(black))
        solve(owner, black, color = "WHITE")

        val row = clusterRows(owner).single()

        assertEquals(200.0 / 3, row.number("rateBefore"))
        assertEquals(null, row.number("rateNow"))
        assertEquals("INSUFFICIENT_DATA", row.text("trend"))
    }

    @Test
    fun `unlisted clusters have rows numbered after the library's ranks`() {
        val owner = owner()
        val listed = analysed()
        val small = analysed()
        val oneGame = analysed()
        play(owner.account, listed, -1, "inac", "good")
        play(owner.account, small, -1, "blun", "blun")
        val single = game(owner.account, playedAt = SOLVED_AT.minusSeconds(60))
        occurrence(single, oneGame, ply = 1, move = "mist")
        occurrence(single, oneGame, ply = 3, move = "mist")
        val snapshot = snapshot(owner.account)
        val listedCluster = cluster(snapshot, listOf(listed))
        val smallCluster = cluster(snapshot, listOf(small), index = 1, size = 3)
        val oneGameCluster = cluster(snapshot, listOf(oneGame), index = 2)
        listOf(listed, small, oneGame).forEach { solve(owner, it) }

        val ranks = clusterRows(owner).associate { it.text("clusterId") to it.path("rank").asInt() }

        assertEquals(listOf(listedCluster.id.toString()), weaknesses(owner.account).map { it.text("clusterId") })
        assertEquals(
            mapOf(listedCluster.id.toString() to 1, smallCluster.id.toString() to 2, oneGameCluster.id.toString() to 3),
            ranks,
        )
    }

    @ParameterizedTest
    @CsvSource("4, INSUFFICIENT_DATA", "5, IMPROVING")
    fun `a cluster needs five games on each side for a trend`(
        gamesAfter: Int,
        trend: String,
    ) {
        val owner = owner()
        val position = analysed()
        play(owner.account, position, -1, "blun", "good", "good", "good", "good")
        play(owner.account, position, 1, *Array(gamesAfter) { "good" })
        cluster(snapshot(owner.account), listOf(position))
        solve(owner, position)

        val row = clusterRows(owner).single()

        assertEquals(trend, row.text("trend"))
        assertEquals(-100.0, row.number("change"))
    }

    @ParameterizedTest
    @CsvSource("-1, 1", "1, -1")
    fun `the headline band covers both periods and ignores undated games`(
        blunderDay: Int,
        mistakeDay: Int,
    ) {
        val owner = owner()
        val position = analysed()
        play(owner.account, position, blunderDay, "blun")
        play(owner.account, position, mistakeDay, "mist")
        play(owner.account, position, null, "blun")
        val mistakesOnly = analysed()
        play(owner.account, mistakesOnly, -1, "mist")
        play(owner.account, mistakesOnly, null, "blun")
        val snapshot = snapshot(owner.account)
        val both = cluster(snapshot, listOf(position))
        cluster(snapshot, listOf(mistakesOnly), index = 1)
        solve(owner, position)
        solve(owner, mistakesOnly)

        val exact = exactRows(owner).associate { it.text("positionId") to it.text("headlineBand") }
        val clusters = clusterRows(owner).associateBy { it.text("clusterId") == both.id.toString() }

        assertEquals("BLUNDER", exact[position.id.toString()])
        assertEquals("MISTAKE", exact[mistakesOnly.id.toString()])
        assertEquals("BLUNDER", clusters.getValue(true).text("headlineBand"))
        assertEquals("MISTAKE", clusters.getValue(false).text("headlineBand"))
        assertEquals(2, clusters.getValue(true).path("evaluatedOccurrences").asInt())
        assertEquals(1, clusters.getValue(true).path("undatedExcluded").asInt())
    }

    @Test
    fun `another user of the same account does not see my practice`() {
        val owner = owner()
        val position = analysed()
        play(owner.account, position, -1, "blun")
        cluster(snapshot(owner.account), listOf(position))
        solve(owner, position)
        val other = session().also { connect(it, owner.account) }

        listOf("positions", "weaknesses").forEach {
            val body = json(exchange("/api/progress/$it?accountId=${owner.account.id}", owner = other))
            assertTrue(body.path("positions").isEmpty && (it == "positions" || body.isEmpty), body.toString())
        }
    }

    @Test
    fun `every progress read requires a connected account`() {
        val owner = owner()
        val other = createTestAccount()

        listOf("positions", "weaknesses", "weaknesses/${UUID.randomUUID()}").forEach { path ->
            fun status(
                query: String,
                signedIn: Boolean = true,
            ) = exchange("/api/progress/$path$query", owner = owner.session.takeIf { signedIn }).statusCode

            assertEquals(HttpStatus.UNAUTHORIZED, status("?accountId=${owner.account.id}", signedIn = false), path)
            assertEquals(HttpStatus.BAD_REQUEST, status(""), path)
            assertEquals(HttpStatus.NOT_FOUND, status("?accountId=${other.id}"), path)
            assertEquals(HttpStatus.NOT_FOUND, status("?accountId=${UUID.randomUUID()}"), path)
        }
    }
}
