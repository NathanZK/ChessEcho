package com.chessprobe.integration.controller

import com.chessprobe.domain.ChessAccount
import com.chessprobe.domain.Position
import com.chessprobe.domain.clustering.ClusterType
import com.chessprobe.service.auth.EstablishedSession
import com.fasterxml.jackson.databind.JsonNode
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Test
import org.springframework.http.HttpEntity
import org.springframework.http.HttpHeaders
import org.springframework.http.HttpMethod
import org.springframework.http.HttpStatus
import org.springframework.http.ResponseEntity
import java.util.UUID
import kotlin.test.assertEquals
import kotlin.test.assertNotEquals
import kotlin.test.assertTrue

private const val WHITE_FEN = "8/8/8/8/8/8/8/K6k w - - 0 1"
private const val BLACK_FEN = "8/8/8/8/8/8/8/K6k b - - 0 1"
private const val STARTED_AT = "X-Queue-Started-At"

/** #888: `GET /api/puzzles` serves the member positions of the account's active clusters. */
class ClusterPuzzleQueueIntegrationTest : RecurringWeaknessApiFixture() {
    private val attempts = mutableListOf<UUID>()

    @AfterEach
    fun removeAttempts() {
        attempts.forEach { jdbcTemplate.update("DELETE FROM training_attempt WHERE id = ?", it) }
    }

    /** A move the user made at a position, in a game of its own. */
    private class Seen(
        val loss: Double?,
        val speed: String? = "rapid",
        val thinkMs: Long? = null,
    )

    /** A position the account reached once per [seen]; every distinct loss is its own move, `d4` being best. */
    private fun played(
        account: ChessAccount,
        vararg seen: Seen,
        color: String = "WHITE",
        bestMove: String? = "d4",
    ): Position {
        val position = position(if (color == "WHITE") WHITE_FEN else BLACK_FEN)
        val losses = linkedMapOf<String, Double>()
        seen.forEachIndexed { index, it ->
            val move = if (it.loss == null) "unevaluated" else "m$index"
            it.loss?.let { loss -> losses[move] = loss }
            occurrence(game(account, timeControl = it.speed), position, move = move, decisionTimeMs = it.thinkMs, color = color)
        }
        analysis(position, losses, bestMove)
        return position
    }

    /** A position reached twice with [loss]. */
    private fun playedTwice(
        account: ChessAccount,
        loss: Double,
    ) = played(account, Seen(loss), Seen(loss))

    private fun queue(
        account: ChessAccount,
        query: String = "",
        session: EstablishedSession? = null,
    ): ResponseEntity<String> {
        val selector = if (session == null) "username=${account.username}" else "accountId=${account.id}"
        return exchange("/api/puzzles?$selector&limit=500$query", owner = session)
    }

    private fun puzzles(
        account: ChessAccount,
        query: String = "",
        session: EstablishedSession? = null,
    ): List<JsonNode> = json(queue(account, query, session)).toList()

    private fun List<JsonNode>.ids() = map { UUID.fromString(it.path("puzzleId").asText()) }

    private fun JsonNode.weakness(field: String) = path("weakness").path(field).asText()

    private fun event(
        owner: Owner,
        position: Position,
        type: String,
        session: EstablishedSession = owner.session,
    ) {
        val body = """{"positionId":"${position.id}","playerColor":"WHITE","eventType":"$type","accountId":"${owner.account.id}"}"""
        val response = exchange("/api/puzzles/events", HttpMethod.POST, owner = session, body = body)
        assertEquals(HttpStatus.ACCEPTED, response.statusCode, response.body)
    }

    private fun attempt(
        owner: Owner,
        position: Position,
        extra: String,
        outcome: String = "SUBMITTED",
    ) {
        val id = UUID.randomUUID()
        attempts += id
        val body =
            """{"attemptId":"$id","puzzleId":"${position.id}","positionId":"${position.id}","accountId":"${owner.account.id}",""" +
                """"mode":"OFF","outcome":"$outcome",$extra}"""
        val response = exchange("/api/puzzles/attempt", HttpMethod.POST, owner = owner.session, body = body)
        assertEquals(HttpStatus.OK, response.statusCode, response.body)
    }

    private fun counts(
        owner: Owner,
        position: Position,
    ) = json(
        exchange("/api/puzzles/${position.id}/attempt-count?accountId=${owner.account.id}&playerColor=WHITE", owner = owner.session),
    )

    private fun oneCluster(
        account: ChessAccount,
        vararg positions: Position,
        type: ClusterType = ClusterType.STRUCTURAL,
    ) = cluster(snapshot(account, type), positions.toList())

    @Test
    fun `only member positions of active clusters with a best move are served`() {
        val account = createTestAccount()
        // An exact-position weakness in no cluster: reached five times with large losses.
        val exact = played(account, Seen(2.0), Seen(2.0), Seen(2.0), Seen(2.0), Seen(2.0))
        assertTrue(json(exchange("/api/positions/weaknesses?username=${account.username}&playerColor=WHITE")).size() > 0)
        assertEquals(emptyList(), puzzles(account), "nothing built")

        val member = playedTwice(account, 1.0)
        val noBestMove = played(account, Seen(1.0), Seen(1.0), bestMove = null)
        val unplayable = played(account, Seen(2.0), Seen(2.0), bestMove = null)
        val snapshot = snapshot(account)
        cluster(snapshot, listOf(member, noBestMove), 0)
        cluster(snapshot, listOf(unplayable), 1)

        val served = puzzles(account)

        assertEquals(listOf(member.id), served.ids())
        assertTrue(exact.id !in served.ids())
        assertEquals("1", served.single().weakness("puzzleCount"))
        // The unplayable weakness is more costly, so the Library ranks it first; the number is not reused.
        assertEquals("2", served.single().weakness("rank"))
    }

    @Test
    fun `each puzzle carries its weakness and position facts`() {
        val account = createTestAccount()
        val position = played(account, Seen(1.0), Seen(1.0), Seen(0.0))
        val cluster = oneCluster(account, position, type = ClusterType.DYNAMIC)

        val puzzle = puzzles(account).single()

        assertEquals(position.id.toString(), puzzle.path("puzzleId").asText())
        val weakness = puzzle.path("weakness")
        assertEquals(cluster.id.toString(), weakness.path("clusterId").asText())
        assertEquals("DYNAMIC", weakness.path("clusterType").asText())
        assertEquals("MISTAKE", weakness.path("criticality").asText())
        listOf("rank", "puzzleCount", "indexInWeakness").forEach { assertEquals(1, weakness.path(it).asInt(), it) }
        assertEquals(WHITE_FEN, puzzle.path("fen").asText())
        assertEquals("WHITE", puzzle.path("playerColor").asText())
        assertEquals("d4", puzzle.path("targetMove").asText())
        assertEquals(3, puzzle.path("timesReached").asInt())
        assertEquals(2, puzzle.path("mistakeCount").asInt())
        assertEquals(66.67, puzzle.path("mistakeRate").asDouble())
        assertEquals(1.0, puzzle.path("priority").asDouble())
        assertEquals(listOf("m0", "m1"), puzzle.path("movesPlayed").map { it.path("move").asText() })
        assertEquals(2, puzzle.path("gameUrls").size())
    }

    @Test
    fun `a move the user lost with in a game is never listed as acceptable`() {
        val account = createTestAccount()
        // 0.5 is within the 0.80 acceptable bound and also an error; 0.2 is neither a mistake nor refused.
        val position = played(account, Seen(0.5), Seen(0.2))
        oneCluster(account, position)

        val puzzle = puzzles(account).single()

        assertEquals(listOf("m1"), puzzle.path("acceptableMoves").map { it.path("move").asText() })
        assertEquals(listOf("m0"), puzzle.path("movesPlayed").map { it.path("move").asText() })
    }

    @Test
    fun `loss and decision timing tags use each game's own speed and evaluated moves`() {
        val account = createTestAccount()
        val cases =
            listOf(
                listOf(Seen(1.49), Seen(1.49)) to emptyList(),
                listOf(Seen(1.50), Seen(0.0)) to listOf("LOSS"),
                listOf(Seen(0.5, "blitz", 30_000), Seen(0.5)) to listOf("DECISION_TIME"),
                listOf(Seen(0.5, "blitz", 29_900), Seen(0.5)) to emptyList(),
                listOf(Seen(0.5, "rapid", 60_000), Seen(0.5)) to listOf("DECISION_TIME"),
                listOf(Seen(0.5, "rapid", 59_900), Seen(0.5)) to emptyList(),
                listOf(Seen(2.0, "rapid", 200_000), Seen(0.5)) to listOf("LOSS", "DECISION_TIME"),
                listOf(Seen(0.5, "daily", 900_000), Seen(0.5, null, 900_000)) to emptyList(),
                listOf(Seen(null, "rapid", 900_000), Seen(0.5)) to emptyList(),
            )
        val positions = cases.map { (seen, _) -> played(account, *seen.toTypedArray()) }
        oneCluster(account, *positions.toTypedArray())

        val tags = puzzles(account).associate { UUID.fromString(it.path("puzzleId").asText()) to it.path("tags").map(JsonNode::asText) }

        cases.forEachIndexed { index, (_, expected) -> assertEquals(expected, tags[positions[index].id], "case $index") }
    }

    @Test
    fun `weaknesses are ordered by cost across types and puzzles by their loss`() {
        val account = createTestAccount()
        val small = playedTwice(account, 0.4)
        val large = playedTwice(account, 0.9)
        val worst = playedTwice(account, 2.0)
        val snapshot = snapshot(account)
        val structural = cluster(snapshot, listOf(small, large), 0)
        val cheaper = cluster(snapshot, listOf(playedTwice(account, 0.3)), 1)
        val dynamic = oneCluster(account, worst, type = ClusterType.DYNAMIC)

        val served = puzzles(account).filter { it.weakness("clusterId") != cheaper.id.toString() }

        // A filter that leaves only the second structural weakness does not renumber it.
        assertEquals(listOf("2"), puzzles(account, "&clusterId=${cheaper.id}").map { it.weakness("rank") })
        assertEquals(listOf(worst.id, large.id, small.id), served.ids())
        assertEquals(
            listOf(dynamic.id, structural.id, structural.id).map { it.toString() },
            served.map { it.weakness("clusterId") },
        )
        assertEquals(listOf("1", "1", "1"), served.map { it.weakness("rank") })
        assertEquals(listOf("1", "1", "2"), served.map { it.weakness("indexInWeakness") })
        assertEquals(listOf("1", "2", "2"), served.map { it.weakness("puzzleCount") })
    }

    @Test
    fun `paging one queue is unaffected by events recorded while stepping through it`() {
        val owner = owner()
        val first = playedTwice(owner.account, 0.9)
        val second = playedTwice(owner.account, 0.7)
        val third = playedTwice(owner.account, 0.5)
        oneCluster(owner.account, first, second, third)

        fun page(
            number: Int,
            startedAt: String? = null,
        ): Pair<List<UUID>, String> {
            val queueStartedAt = startedAt?.let { "&queueStartedAt=$it" }.orEmpty()
            val response =
                exchange("/api/puzzles?accountId=${owner.account.id}&limit=2&page=$number$queueStartedAt", owner = owner.session)
            return json(response).toList().ids() to response.headers.getFirst(STARTED_AT)!!
        }

        val (pageOne, startedAt) = page(0)
        event(owner, second, "FAILED")
        event(owner, first, "SOLVED")
        val (pageTwo, echoed) = page(1, startedAt)

        assertEquals(listOf(first.id, second.id), pageOne)
        assertEquals(listOf(third.id), pageTwo)
        assertEquals(startedAt, echoed)
        // A new queue reflects both: the failure raises the second position, the solve pushes the first back.
        assertEquals(listOf(second.id, third.id, first.id), puzzles(owner.account, session = owner.session).ids())
    }

    @Test
    fun `the queue start header is sent for an empty queue and exposed to the frontend origin`() {
        val account = createTestAccount()
        val headers = HttpHeaders().apply { origin = "http://localhost:3000" }

        val response =
            restTemplate.exchange(
                "/api/puzzles?username=${account.username}",
                HttpMethod.GET,
                HttpEntity<Unit>(headers),
                String::class.java,
            )

        assertEquals("[]", response.body)
        assertTrue(response.headers.getFirst(STARTED_AT) != null)
        assertTrue(response.headers.accessControlExposeHeaders.contains(STARTED_AT))
    }

    @Test
    fun `a position in both cluster types is served in both with one history`() {
        val owner = owner()
        val shared = playedTwice(owner.account, 0.6)
        val other = playedTwice(owner.account, 0.9)
        oneCluster(owner.account, shared, other)
        oneCluster(owner.account, shared, type = ClusterType.DYNAMIC)

        val before = puzzles(owner.account, session = owner.session)
        assertEquals(2, before.ids().count { it == shared.id })

        attempt(owner, shared, """"solved":false""")
        repeat(2) { event(owner, shared, "FAILED") }

        assertEquals(1, counts(owner, shared).path("failedCount").asInt())
        val structural = puzzles(owner.account, "&clusterType=STRUCTURAL", owner.session)
        assertEquals(listOf(shared.id, other.id), structural.ids(), "the same events schedule it in the other group")
    }

    @Test
    fun `misses on a cluster puzzle count as failed and never as solved`() {
        val owner = owner()
        val position = playedTwice(owner.account, 0.9)
        oneCluster(owner.account, position)

        attempt(owner, position, """"solved":false""") // a wrong move
        attempt(owner, position, """"solved":false""") // the game move
        attempt(owner, position, """"solved":true""", outcome = "EXPIRED")
        attempt(owner, position, """"solved":true,"hintUsed":true""")

        assertEquals(4, counts(owner, position).path("failedCount").asInt())
        assertEquals(0, counts(owner, position).path("solvedCount").asInt())
    }

    @Test
    fun `filters apply together and several tags must all match`() {
        val account = createTestAccount()
        val both = played(account, Seen(2.0, "blitz", 60_000), Seen(0.5, "blitz"))
        val lossOnly = played(account, Seen(2.0, "rapid"), Seen(0.0, "rapid"))
        val timingOnly = played(account, Seen(0.5, "rapid", 90_000), Seen(0.5, "blitz"))
        val black = played(account, Seen(0.2), Seen(0.2), color = "BLACK")
        val structural = oneCluster(account, both, lossOnly, black)
        val dynamic = oneCluster(account, timingOnly, type = ClusterType.DYNAMIC)

        fun ids(query: String) = puzzles(account, query).ids().toSet()

        assertEquals(setOf(both.id, lossOnly.id, timingOnly.id, black.id), ids(""), "no filter hides nothing")
        assertEquals(setOf(both.id), ids("&tag=LOSS&tag=DECISION_TIME"))
        assertEquals(setOf(both.id, timingOnly.id), ids("&tag=DECISION_TIME&timeControl=BLITZ"))
        assertEquals(setOf(timingOnly.id), ids("&tag=DECISION_TIME&timeControl=BLITZ&clusterType=DYNAMIC"))
        assertEquals(setOf(black.id), ids("&playerColor=black"))
        assertEquals(setOf(both.id, lossOnly.id, timingOnly.id), ids("&playerColor=WHITE"))
        assertEquals(ids(""), ids("&playerColor=BOTH"))
        assertEquals(setOf(both.id, timingOnly.id), ids("&minMistakeCount=2"))
        assertEquals(setOf(timingOnly.id), ids("&clusterId=${dynamic.id}"))
        assertEquals(emptySet(), ids("&clusterId=${dynamic.id}&tag=LOSS"))

        val filtered = puzzles(account, "&clusterId=${structural.id}&tag=LOSS")
        assertEquals(setOf(both.id, lossOnly.id), filtered.ids().toSet())
        assertEquals(listOf("2", "2"), filtered.map { it.weakness("puzzleCount") })
        assertEquals(listOf("1", "2"), filtered.map { it.weakness("indexInWeakness") })
    }

    @Test
    fun `invalid values are rejected`() {
        val account = createTestAccount()

        listOf(
            "clusterId=1",
            "clusterType=EXACT",
            "tag=SLOW",
            "timeControl=DAILY",
            "playerColor=RED",
            "minMistakeCount=-1",
            "minMistakeCount=x",
            "page=-1",
            "queueStartedAt=yesterday",
        ).forEach {
            val response = exchange("/api/puzzles?username=${account.username}&$it")
            assertEquals(HttpStatus.BAD_REQUEST, response.statusCode, "$it -> ${response.body}")
        }
    }

    @Test
    fun `a replaced cluster is reported and an unknown one is not found`() {
        val account = createTestAccount()
        val position = playedTwice(account, 0.9)
        val old = snapshot(account)
        val replaced = cluster(old, listOf(position))
        jdbcTemplate.update("UPDATE position_cluster_snapshot SET status = 'SUPERSEDED' WHERE id = ?", old.id)
        val current = snapshot(account)
        cluster(current, listOf(position))
        val singleGame = position()
        val game = game(account)
        occurrence(game, singleGame, ply = 1)
        occurrence(game, singleGame, ply = 3)
        analysis(singleGame)
        val unlisted = cluster(current, listOf(singleGame), 1)
        val foreign = createTestAccount()
        val foreignCluster = oneCluster(foreign, playedTwice(foreign, 0.9))

        val superseded = queue(account, "&clusterId=${replaced.id}")

        assertEquals(HttpStatus.NOT_FOUND, superseded.statusCode)
        assertEquals("CLUSTER_SUPERSEDED", objectMapper.readTree(superseded.body).path("error").asText())
        assertEquals(HttpStatus.NOT_FOUND, queue(account, "&clusterId=${UUID.randomUUID()}").statusCode)
        assertEquals(HttpStatus.NOT_FOUND, queue(account, "&clusterId=${foreignCluster.id}").statusCode)
        assertEquals(emptyList(), puzzles(account, "&clusterId=${unlisted.id}"))
    }

    @Test
    fun `account access is unchanged and guests get the baseline order`() {
        val owner = owner()
        val costly = playedTwice(owner.account, 0.9)
        val cheap = playedTwice(owner.account, 0.7)
        oneCluster(owner.account, costly, cheap)
        event(owner, costly, "SOLVED")
        val stranger = session()

        assertEquals(listOf(cheap.id, costly.id), puzzles(owner.account, session = owner.session).ids())
        assertEquals(listOf(costly.id, cheap.id), puzzles(owner.account).ids(), "guest")
        assertEquals(listOf(costly.id, cheap.id), puzzles(owner.account, session = stranger).ids(), "another user")
        assertEquals(HttpStatus.UNAUTHORIZED, exchange("/api/puzzles?accountId=${owner.account.id}").statusCode)
        assertEquals(HttpStatus.BAD_REQUEST, exchange("/api/puzzles?username=${owner.account.username}", owner = stranger).statusCode)
        assertEquals(HttpStatus.NOT_FOUND, exchange("/api/puzzles?accountId=${UUID.randomUUID()}", owner = stranger).statusCode)
        assertEquals(HttpStatus.NOT_FOUND, exchange("/api/puzzles?username=nobody-here").statusCode)
    }

    /** #457: history is read per user, so a neighbour's practice of the same shared positions never leaks in. */
    @Test
    fun `each user is scheduled from their own history only`() {
        val owner = owner()
        val first = playedTwice(owner.account, 0.9)
        val second = playedTwice(owner.account, 0.7)
        oneCluster(owner.account, first, second)
        val stranger = session()

        repeat(6) { event(owner, second, "FAILED") }
        event(owner, first, "SOLVED", stranger)

        val own = puzzles(owner.account, session = owner.session)
        val theirs = puzzles(owner.account, session = stranger)

        assertEquals(listOf(second.id, first.id), own.ids())
        assertEquals(listOf(second.id, first.id), theirs.ids())
        repeat(6) { event(owner, first, "FAILED", stranger) }
        event(owner, second, "SOLVED", stranger)
        assertEquals(own.ids(), puzzles(owner.account, session = owner.session).ids())
        assertNotEquals(own.ids(), puzzles(owner.account, session = stranger).ids())
    }

    @Test
    fun `query count does not grow with the number of clusters`() {
        fun clustered(clusters: Int): Owner {
            val owner = owner()
            val snapshot = snapshot(owner.account)
            repeat(clusters) { index ->
                val position = playedTwice(owner.account, 0.5)
                cluster(snapshot, listOf(position), index)
                event(owner, position, "FAILED")
            }
            return owner
        }

        fun queriesFor(
            owner: Owner,
            expected: Int,
        ): Int {
            RequestThreadStatementCounter.count.set(0)
            assertEquals(expected, puzzles(owner.account, session = owner.session).size)
            return RequestThreadStatementCounter.count.get()
        }
        val one = clustered(1)
        val many = clustered(200)

        val queriesForOne = queriesFor(one, 1)
        val queriesForMany = queriesFor(many, 200)

        assertTrue(queriesForOne > 0)
        assertEquals(queriesForOne, queriesForMany)
    }
}
