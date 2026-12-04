package com.chessprobe.integration.controller

import com.chessprobe.domain.ChessAccount
import com.chessprobe.domain.MoveEvaluation
import com.chessprobe.domain.Position
import com.chessprobe.domain.clustering.ClusterType
import com.chessprobe.domain.clustering.PositionCluster
import com.chessprobe.domain.clustering.PositionClusterSnapshot
import com.chessprobe.domain.clustering.PositionClusterSnapshotStatus
import com.chessprobe.service.GameParserService
import com.fasterxml.jackson.databind.JsonNode
import org.junit.jupiter.api.Test
import org.springframework.http.HttpStatus
import java.time.Instant
import java.util.UUID
import kotlin.system.measureTimeMillis
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/** Issue #886: cluster statistics read from the active snapshot at a fixed error threshold. */
class RecurringWeaknessStatisticsIntegrationTest : RecurringWeaknessApiFixture() {
    /** One occurrence per loss, each in its own game; a null loss is an unevaluated occurrence. */
    private fun clusterWithLosses(
        account: ChessAccount,
        snapshot: PositionClusterSnapshot,
        losses: List<Double?>,
        index: Int = 0,
        id: UUID = UUID.randomUUID(),
    ): PositionCluster {
        val position = position()
        val moves = losses.indices.map { "m$it" }
        losses.forEachIndexed { i, _ -> occurrence(game(account), position, move = moves[i]) }
        val evaluated = losses.mapIndexedNotNull { i, loss -> loss?.let { moves[i] to it } }.toMap()
        if (evaluated.isNotEmpty()) analysis(position, evaluated)
        return cluster(snapshot, listOf(position), index, id)
    }

    private fun JsonNode.fieldSet(): Set<String> = fieldNames().asSequence().toSet()

    private fun JsonNode.ids(): List<UUID> = map { UUID.fromString(it.path("clusterId").asText()) }

    @Test
    fun `each cluster exposes the agreed statistics with 3 of 12 occurrences evaluated`() {
        val owner = owner()
        clusterWithLosses(owner.account, snapshot(owner.account), listOf(0.30, 0.80, 1.50) + List(9) { null })

        val card = weaknesses(owner.account).single()

        assertEquals(
            setOf(
                "clusterId",
                "clusterType",
                "representativeFen",
                "memberPositionCount",
                "totalOccurrences",
                "distinctGamesCount",
                "mistakeCount",
                "rates",
                "evaluatedOccurrences",
                "unevaluatedOccurrences",
                "evalLossDistribution",
                "evalLossPercentages",
                "meanMistakeLoss",
                "criticality",
                "timeControlDecisionStats",
                "playablePositionCount",
                "results",
                "formatBreakdown",
            ),
            card.fieldSet(),
        )
        assertEquals(3, card.path("evaluatedOccurrences").asInt())
        assertEquals(9, card.path("unevaluatedOccurrences").asInt())
        assertEquals(setOf("inaccuracy", "mistake", "blunder"), card.path("rates").fieldSet())
        listOf("inaccuracy", "mistake", "blunder").forEach {
            assertEquals(100.0 / 3, card.path("rates").path(it).asDouble(), 1e-9)
        }
        assertEquals(setOf("NO_CONCERN", "INACCURACY", "MISTAKE", "BLUNDER"), card.path("evalLossPercentages").fieldSet())
        assertEquals(100.0, card.path("evalLossPercentages").sumOf { it.asDouble() }, 1e-9)
        assertEquals("MISTAKE", card.path("criticality").asText())
    }

    @Test
    fun `a cluster with no evaluated occurrence reports null rates and shares`() {
        val owner = owner()
        clusterWithLosses(owner.account, snapshot(owner.account), listOf(null, null))

        val card = weaknesses(owner.account).single()

        assertTrue(card.path("rates").isNull)
        assertTrue(card.path("evalLossPercentages").isNull)
        assertTrue(card.path("meanMistakeLoss").isNull)
        assertTrue(card.path("criticality").isNull)
    }

    @Test
    fun `decision time is averaged and classified per time control`() {
        val owner = owner()
        val position = position()
        occurrence(game(owner.account, "rapid"), position, decisionTimeMs = 100_000)
        occurrence(game(owner.account, "rapid"), position, decisionTimeMs = 150_000)
        occurrence(game(owner.account, "daily"), position, decisionTimeMs = 5_000)
        occurrence(game(owner.account, "blitz"), position, decisionTimeMs = null)
        cluster(snapshot(owner.account), listOf(position))

        val stats = weaknesses(owner.account).single().path("timeControlDecisionStats").single()

        assertEquals("RAPID", stats.path("timeControl").asText())
        assertEquals(2, stats.path("occurrences").asInt())
        assertEquals(125_000, stats.path("averageDecisionTimeMs").asLong())
        assertEquals("CRITICAL", stats.path("decisionSeverity").asText())
    }

    @Test
    fun `statistics do not change with the options a discovery job is sent`() {
        val owner = owner()
        val snapshot = snapshot(owner.account)
        snapshot(owner.account, ClusterType.DYNAMIC)
        clusterWithLosses(owner.account, snapshot, listOf(0.1, 0.5, 2.0))

        discover(owner.account, ""","minEvalLoss":0.3""")
        val first = weaknesses(owner.account)
        discover(owner.account, ""","minEvalLoss":5.0,"timeControls":["BULLET"],"fromDate":"2030-01"""")
        val second = weaknesses(owner.account)

        assertEquals(1, first.size())
        assertEquals(first, second)
    }

    @Test
    fun `both types are listed together by mean mistake loss with ties and error-free clusters`() {
        val owner = owner()
        val structural = snapshot(owner.account)
        val dynamic = snapshot(owner.account, ClusterType.DYNAMIC)
        val tieIds = listOf(UUID.randomUUID(), UUID.randomUUID()).sortedBy { it.toString() }
        val errorFree = clusterWithLosses(owner.account, structural, listOf(0.0, 0.1, 0.2), index = 0)
        val inaccuracy = clusterWithLosses(owner.account, structural, listOf(0.5, 0.0), index = 1)
        // 0.7 and 0.9 average exactly 0.80, the Mistake boundary.
        val mistake = clusterWithLosses(owner.account, dynamic, listOf(0.7, 0.9), index = 0)
        val blunder = clusterWithLosses(owner.account, structural, listOf(1.4, 1.6), index = 2)
        val tieSecond = clusterWithLosses(owner.account, structural, listOf(0.4, 0.4), index = 3, id = tieIds[1])
        val tieFirst = clusterWithLosses(owner.account, dynamic, listOf(0.4, 0.4), index = 1, id = tieIds[0])
        val tieMoreOccurrences = clusterWithLosses(owner.account, dynamic, listOf(0.4, 0.4, 0.0), index = 2)

        val list = weaknesses(owner.account)

        assertEquals(
            listOf(blunder.id, mistake.id, inaccuracy.id, tieMoreOccurrences.id, tieFirst.id, tieSecond.id, errorFree.id),
            list.ids(),
        )
        assertEquals(listOf("BLUNDER", "MISTAKE", "INACCURACY"), list.toList().take(3).map { it.path("criticality").asText() })
        assertEquals(1.50, list[0].path("meanMistakeLoss").asDouble())
        assertEquals(0.80, list[1].path("meanMistakeLoss").asDouble())
        assertTrue(list.last().path("criticality").isNull)
        val dynamicOnly = json(exchange("/api/weaknesses/recurring?username=${owner.account.username}&clusterType=DYNAMIC"))
        assertEquals(listOf(mistake.id, tieMoreOccurrences.id, tieFirst.id), dynamicOnly.ids())
    }

    @Test
    fun `playable position count counts member positions with a best move`() {
        val owner = owner()
        val snapshot = snapshot(owner.account)
        val noBestMove = position()
        val unanalysed = position()
        val playable = position()
        listOf(noBestMove, unanalysed, playable).forEach {
            occurrence(game(owner.account), it)
            occurrence(game(owner.account), it)
        }
        analysis(noBestMove, bestMove = null)
        analysis(playable)
        val none = cluster(snapshot, listOf(noBestMove, unanalysed), index = 0)
        val one = cluster(snapshot, listOf(playable), index = 1)

        val counts = weaknesses(owner.account).associate { it.path("clusterId").asText() to it.path("playablePositionCount").asInt() }

        assertEquals(0, counts[none.id.toString()])
        assertEquals(1, counts[one.id.toString()])
    }

    @Test
    fun `a position reached three times is one row listing its three occurrences`() {
        val owner = owner()
        val position = position()
        val older = game(owner.account, playedAt = Instant.parse("2026-03-01T00:00:00Z"))
        val newer =
            game(owner.account, playedAt = Instant.parse("2026-04-01T00:00:00Z"), analysisRequestedAt = Instant.now())
        val undated = game(owner.account, playedAt = null)
        evaluateOpeningE4()
        occurrence(older, position, ply = 5, move = "h6")
        occurrence(newer, position, ply = 7, move = "Nf6")
        occurrence(undated, position, ply = 3, move = "a3")
        analysis(position, mapOf("h6" to 1.8, "Nf6" to 0.0))
        val cluster = cluster(snapshot(owner.account), listOf(position))

        val page = positions(owner, cluster.id)

        assertEquals(1, page.path("totalElements").asInt())
        val row = page.path("positions").single()
        assertEquals(3, row.path("occurrenceCount").asInt())
        assertEquals("2026-04-01T00:00:00Z", row.path("lastPlayedAt").asText())
        assertEquals("BLUNDER", row.path("headlineBand").asText())
        assertEquals("Nf6", row.path("movePlayed").asText())
        val occurrences = row.path("occurrences").toList()
        assertEquals(listOf("Nf6", "h6", "a3"), occurrences.map { it.path("movePlayed").asText() })
        assertEquals(listOf("NO_CONCERN", "BLUNDER", "UNEVALUATED"), occurrences.map { it.path("severity").asText() })
        assertTrue(occurrences[2].path("playedAt").isNull)
        assertTrue(occurrences[2].path("evalLoss").isNull)
        assertEquals(newer.id.toString(), occurrences[0].path("gameId").asText())
        assertEquals(newer.platformGameId, occurrences[0].path("platformGameId").asText())
        assertEquals(7, occurrences[0].path("plyNumber").asInt())
        // Only the requested game has every ply evaluated (ANALYZED); the others share the evaluation but were never asked for.
        assertEquals(listOf(true, false, false), occurrences.map { it.path("gameAnalysed").asBoolean() })
        assertTrue(occurrences.all { it.path("gameAnalysed").isBoolean })
    }

    /** Evaluates `e4` from the start position, the only ply of every fixture game (`1. e4 *`). */
    private fun evaluateOpeningE4() {
        val startFen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"
        val hash = GameParserService.generateHash(startFen)
        val start = positionRepository.findByHash(hash) ?: positionRepository.save(Position(hash = hash, fen = startFen))
        val stored = engineAnalysisRepository.findByPositionIdWithMoveEvaluations(start.id)
        when {
            stored == null -> analysis(start, mapOf("e4" to 0.0))
            stored.moveEvaluations.none { it.move == "e4" } -> {
                stored.moveEvaluations.add(MoveEvaluation(engineAnalysis = stored, move = "e4", evalLossFromBest = 0.0))
                engineAnalysisRepository.save(stored)
            }
        }
    }

    @Test
    fun `pages count member positions and headline band is null when none is evaluated`() {
        val owner = owner()
        val first = position()
        val second = position()
        repeat(3) { occurrence(game(owner.account), first) }
        occurrence(game(owner.account, playedAt = Instant.parse("2026-01-01T00:00:00Z")), second)
        val cluster = cluster(snapshot(owner.account), listOf(first, second))

        val page = positions(owner, cluster.id, "?page=1&size=1")

        assertEquals(2, page.path("totalElements").asInt())
        assertEquals(2, page.path("totalPages").asInt())
        assertEquals(
            second.id.toString(),
            page
                .path("positions")
                .single()
                .path("positionId")
                .asText(),
        )
        assertTrue(
            page
                .path("positions")
                .single()
                .path("headlineBand")
                .isNull,
        )
    }

    @Test
    fun `the card shows the first row, playableOnly skips unplayable positions and unpromoted clusters are not served`() {
        val owner = owner()
        val older = position("r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3")
        val newest = position("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1")
        occurrence(game(owner.account, playedAt = Instant.parse("2026-01-01T00:00:00Z")), older)
        occurrence(game(owner.account, playedAt = Instant.parse("2026-02-01T00:00:00Z")), newest)
        analysis(older)
        val snapshot = snapshot(owner.account)
        val cluster = cluster(snapshot, listOf(older, newest))

        assertEquals(newest.fen, weaknesses(owner.account).single().path("representativeFen").asText())
        assertEquals(newest.fen, positions(owner, cluster.id).path("positions")[0].path("fen").asText())
        val playable = positions(owner, cluster.id, "?playableOnly=true")
        assertEquals(
            older.id.toString(),
            playable
                .path("positions")
                .single()
                .path("positionId")
                .asText(),
        )

        snapshot.status = PositionClusterSnapshotStatus.EXPERIMENTAL
        snapshotRepository.save(snapshot)
        val unpromoted = exchange("/api/weaknesses/recurring/${cluster.id}/positions", owner = owner.session)
        assertEquals(HttpStatus.NOT_FOUND, unpromoted.statusCode)
        assertTrue(objectMapper.readTree(unpromoted.body).path("error").asText() != "CLUSTER_SUPERSEDED")
    }

    @Test
    fun `results count each game once from the account side`() {
        val owner = owner()
        val first = position()
        val second = position()
        val bothPositions = game(owner.account, result = "win")
        occurrence(bothPositions, first, ply = 1)
        occurrence(bothPositions, second, ply = 3)
        occurrence(game(owner.account, result = "agreed"), first)
        // "win" is White's result, so the account playing Black lost.
        occurrence(game(owner.account, result = "win"), second, color = "BLACK")
        occurrence(game(owner.account, result = null), second)
        cluster(snapshot(owner.account), listOf(first, second))

        val results = weaknesses(owner.account).single().path("results")

        assertEquals(1, results.path("wins").asInt())
        assertEquals(1, results.path("draws").asInt())
        assertEquals(1, results.path("losses").asInt())
        assertEquals(50.0, results.path("scoreRate").asDouble())
    }

    @Test
    fun `statistics survive without any job and an unrelated import`() {
        val owner = owner()
        clusterWithLosses(owner.account, snapshot(owner.account), listOf(0.5, 2.0))
        // No discovery job has run in this process: the state a restarted application is in.
        val before = weaknesses(owner.account)

        occurrence(game(owner.account), position())

        assertEquals(1, before.size())
        assertEquals(before, weaknesses(owner.account))
    }

    @Test
    fun `listing query count does not grow with the number of clusters`() {
        val one = owner()
        clusterWithLosses(one.account, snapshot(one.account), listOf(0.5, 2.0))
        val many = owner()
        val snapshot = snapshot(many.account)
        val positions: List<Position> = (0 until 200).map { position() }
        positions.forEachIndexed { index, position ->
            // Games of their own, so a query per game would show up too.
            repeat(2) { occurrence(game(many.account), position) }
            analysis(position, mapOf("e4" to 0.5))
            cluster(snapshot, listOf(position), index)
        }

        fun queriesFor(account: ChessAccount): Pair<Int, Long> {
            RequestThreadStatementCounter.count.set(0)
            var size = 0
            val millis = measureTimeMillis { size = weaknesses(account).size() }
            assertEquals(if (account.id == one.account.id) 1 else 200, size)
            return RequestThreadStatementCounter.count.get() to millis
        }

        val (queriesForOne, _) = queriesFor(one.account)
        val (queriesForMany, millis) = queriesFor(many.account)

        println("GET /api/weaknesses/recurring with 200 clusters: $millis ms, $queriesForMany statements")
        assertTrue(queriesForOne > 0)
        assertEquals(queriesForOne, queriesForMany)
    }
}
