package com.chessprobe.integration.controller

import com.chessprobe.AbstractIntegrationTest
import com.chessprobe.domain.AccountConnection
import com.chessprobe.domain.ChessAccount
import com.chessprobe.domain.EngineAnalysis
import com.chessprobe.domain.Game
import com.chessprobe.domain.MoveEvaluation
import com.chessprobe.domain.Position
import com.chessprobe.domain.PositionOccurrence
import com.chessprobe.domain.clustering.ClusterType
import com.chessprobe.domain.clustering.PositionCluster
import com.chessprobe.domain.clustering.PositionClusterAssignment
import com.chessprobe.domain.clustering.PositionClusterAssignmentId
import com.chessprobe.domain.clustering.PositionClusterAssignmentStatus
import com.chessprobe.domain.clustering.PositionClusterSnapshot
import com.chessprobe.domain.clustering.PositionClusterSnapshotStatus
import com.chessprobe.repository.EngineAnalysisRepository
import com.chessprobe.repository.GameRepository
import com.chessprobe.repository.PositionOccurrenceRepository
import com.chessprobe.repository.PositionRepository
import com.chessprobe.repository.UserPositionStatsRepository
import com.chessprobe.repository.clustering.PositionClusterAssignmentRepository
import com.chessprobe.repository.clustering.PositionClusterRepository
import com.chessprobe.repository.clustering.PositionClusterSnapshotRepository
import com.chessprobe.service.ChessComClient
import com.chessprobe.service.EngineAnalysisService
import com.chessprobe.service.auth.EstablishedSession
import com.chessprobe.service.auth.IdentitySessionService
import com.chessprobe.service.auth.VerifiedIdentityClaims
import com.chessprobe.service.similarity.PersonalDynamicCorpusProvider
import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import org.hibernate.resource.jdbc.spi.StatementInspector
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.BeforeEach
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.test.context.SpringBootTest
import org.springframework.boot.test.web.client.TestRestTemplate
import org.springframework.http.HttpEntity
import org.springframework.http.HttpHeaders
import org.springframework.http.HttpMethod
import org.springframework.http.HttpStatus
import org.springframework.http.MediaType
import org.springframework.http.ResponseEntity
import org.springframework.test.context.ActiveProfiles
import org.springframework.test.context.bean.override.mockito.MockitoBean
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean
import java.time.Instant
import java.util.UUID
import java.util.concurrent.atomic.AtomicInteger
import kotlin.test.assertEquals

/**
 * Seeds games, evaluations and cluster snapshots in PostgreSQL and calls the recurring-weakness API.
 *
 * All context configuration lives here so the subclasses share one Spring context, and its pool is small: every cached
 * context holds connections to the one PostgreSQL container.
 */
@SpringBootTest(
    webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT,
    properties = [
        "spring.jpa.properties.hibernate.session_factory.statement_inspector=" +
            "com.chessprobe.integration.controller.RequestThreadStatementCounter",
        "spring.datasource.hikari.maximum-pool-size=5",
        "spring.datasource.hikari.minimum-idle=0",
    ],
)
@ActiveProfiles("test")
abstract class RecurringWeaknessApiFixture : AbstractIntegrationTest() {
    @MockitoBean
    protected lateinit var chessComClient: ChessComClient

    @MockitoSpyBean
    protected lateinit var engineAnalysisService: EngineAnalysisService

    @MockitoSpyBean
    protected lateinit var dynamicCorpusProvider: PersonalDynamicCorpusProvider

    @Autowired
    protected lateinit var restTemplate: TestRestTemplate

    @Autowired
    protected lateinit var objectMapper: ObjectMapper

    @Autowired
    protected lateinit var identitySessionService: IdentitySessionService

    @Autowired
    protected lateinit var gameRepository: GameRepository

    @Autowired
    protected lateinit var positionRepository: PositionRepository

    @Autowired
    protected lateinit var occurrenceRepository: PositionOccurrenceRepository

    @Autowired
    protected lateinit var engineAnalysisRepository: EngineAnalysisRepository

    @Autowired
    protected lateinit var snapshotRepository: PositionClusterSnapshotRepository

    @Autowired
    protected lateinit var clusterRepository: PositionClusterRepository

    @Autowired
    protected lateinit var assignmentRepository: PositionClusterAssignmentRepository

    @Autowired
    protected lateinit var userPositionStatsRepository: UserPositionStatsRepository

    private val accountsBefore = mutableSetOf<UUID>()
    private val positionsBefore = mutableSetOf<UUID>()

    private fun ids(table: String): List<UUID> = jdbcTemplate.queryForList("SELECT id FROM $table", UUID::class.java)

    @BeforeEach
    fun rememberExistingRows() {
        accountsBefore.addAll(ids("chess_account"))
        positionsBefore.addAll(ids("position"))
    }

    /** The PostgreSQL container is shared and other tests count rows globally, so remove what this test seeded. */
    @AfterEach
    fun removeSeededRows() {
        (ids("chess_account") - accountsBefore).forEach {
            drainAsyncWorkerQuiescence(accountId = it, timeoutMs = 20_000)
            jdbcTemplate.update("DELETE FROM async_job WHERE chess_account_id = ?", it)
            jdbcTemplate.update("DELETE FROM chess_account WHERE id = ?", it)
        }
        (ids("position") - positionsBefore).forEach { jdbcTemplate.update("DELETE FROM position WHERE id = ?", it) }
    }

    protected class Owner(
        val session: EstablishedSession,
        val account: ChessAccount,
    )

    protected fun session(): EstablishedSession {
        val subject = "weakness-${UUID.randomUUID()}"
        return identitySessionService.establishSession(
            VerifiedIdentityClaims(
                issuer = "integration-test",
                subject = subject,
                emailSnapshot = "$subject@example.test",
                emailVerified = true,
            ),
            devPrincipal = false,
        )
    }

    protected fun connect(
        session: EstablishedSession,
        account: ChessAccount,
    ) {
        val user = appUserRepository.findById(session.principal.appUserId).orElseThrow()
        accountConnectionRepository.save(AccountConnection(appUser = user, chessAccount = account))
    }

    protected fun owner(): Owner {
        val session = session()
        val account = createTestAccount()
        connect(session, account)
        return Owner(session, account)
    }

    protected fun position(fen: String = "8/8/8/8/8/8/8/K6k w - - 0 1"): Position =
        positionRepository.save(Position(hash = UUID.randomUUID().toString(), fen = fen))

    protected fun game(
        account: ChessAccount,
        timeControl: String? = "rapid",
        playedAt: Instant? = Instant.parse("2026-03-01T10:00:00Z"),
        result: String? = "win",
        analysisRequestedAt: Instant? = null,
    ): Game {
        val id = UUID.randomUUID()
        return gameRepository.save(
            Game(
                chessAccount = account,
                platformGameId = "https://www.chess.com/game/live/$id",
                pgn = "[White \"${account.username}\"]\n[Black \"opponent\"]\n\n1. e4 *",
                timeControl = timeControl,
                playedAt = playedAt,
                result = result,
                analysisRequestedAt = analysisRequestedAt,
            ),
        )
    }

    protected fun occurrence(
        game: Game,
        position: Position,
        ply: Int = 1,
        move: String = "e4",
        decisionTimeMs: Long? = null,
        color: String = "WHITE",
    ): PositionOccurrence =
        occurrenceRepository.save(
            PositionOccurrence(
                game = game,
                position = position,
                chessAccount = game.chessAccount,
                plyNumber = ply,
                movePlayed = move,
                playerColor = color,
                decisionTimeMs = decisionTimeMs,
            ),
        )

    /** Engine analysis whose [losses] map each evaluated move to its loss in pawns. */
    protected fun analysis(
        position: Position,
        losses: Map<String, Double> = emptyMap(),
        bestMove: String? = "d4",
    ) {
        val analysis = EngineAnalysis(position = position, depth = 16, bestMove = bestMove)
        losses.forEach { (move, loss) ->
            analysis.moveEvaluations.add(MoveEvaluation(engineAnalysis = analysis, move = move, evalLossFromBest = loss))
        }
        engineAnalysisRepository.save(analysis)
    }

    protected fun snapshot(
        account: ChessAccount,
        type: ClusterType = ClusterType.STRUCTURAL,
        completedAt: Instant = Instant.now(),
    ): PositionClusterSnapshot =
        snapshotRepository.save(
            PositionClusterSnapshot(
                accountId = account.id,
                snapshotVersion = snapshotRepository.findMaxVersionByAccountIdAndClusterType(account.id, type) + 1,
                clusterType = type,
                status = PositionClusterSnapshotStatus.ACTIVE,
                totalPositions = 10,
                completedAt = completedAt,
            ),
        )

    protected fun cluster(
        snapshot: PositionClusterSnapshot,
        positions: List<Position>,
        index: Int = 0,
        id: UUID = UUID.randomUUID(),
        size: Int = 10,
    ): PositionCluster {
        val cluster =
            clusterRepository.save(
                PositionCluster(id = id, snapshotId = snapshot.id, clusterIndex = index, size = size, centroidVector = "{}"),
            )
        assignmentRepository.saveAll(
            positions.map {
                PositionClusterAssignment(
                    id = PositionClusterAssignmentId(snapshot.id, it.id),
                    clusterId = cluster.id,
                    assignmentStatus = PositionClusterAssignmentStatus.ASSIGNED,
                )
            },
        )
        return cluster
    }

    protected fun exchange(
        path: String,
        method: HttpMethod = HttpMethod.GET,
        owner: EstablishedSession? = null,
        guestToken: String? = null,
        body: String? = null,
    ): ResponseEntity<String> {
        val cookies = mutableListOf("XSRF-TOKEN=$CSRF")
        if (owner != null) cookies += "CHESSPROBE_SESSION=${owner.rawSecret}"
        val headers =
            HttpHeaders().apply {
                add(HttpHeaders.COOKIE, cookies.joinToString("; "))
                add("X-XSRF-TOKEN", CSRF)
                if (guestToken != null) add("X-Discovery-Job-Token", guestToken)
                contentType = MediaType.APPLICATION_JSON
            }
        return restTemplate.exchange(path, method, HttpEntity(body, headers), String::class.java)
    }

    protected fun json(response: ResponseEntity<String>): JsonNode {
        assertEquals(HttpStatus.OK, response.statusCode, response.body)
        return objectMapper.readTree(response.body)
    }

    /** The guest read of the account's recurring weaknesses. */
    protected fun weaknesses(account: ChessAccount): JsonNode = json(exchange("/api/weaknesses/recurring?username=${account.username}"))

    protected fun positions(
        owner: Owner,
        clusterId: UUID,
        query: String = "",
    ): JsonNode = json(exchange("/api/weaknesses/recurring/$clusterId/positions$query", owner = owner.session))

    /** Starts a guest discovery job and waits for it to finish; [extra] is appended to the JSON body. */
    protected fun discover(
        account: ChessAccount,
        extra: String = "",
    ): JsonNode {
        val started = start(account, extra)
        val jobId = UUID.fromString(started.path("jobId").asText())
        check(recurringWeaknessDiscoveryService!!.awaitJobCompletion(jobId, timeoutMs = 30_000)) { "job did not finish" }
        return json(exchange("/api/weaknesses/recurring/jobs/$jobId", guestToken = started.path("guestAccessToken").asText()))
    }

    protected fun start(
        account: ChessAccount,
        extra: String = "",
    ): JsonNode {
        val response =
            exchange(
                "/api/weaknesses/recurring/discover",
                HttpMethod.POST,
                body = """{"username":"${account.username}"$extra}""",
            )
        assertEquals(HttpStatus.ACCEPTED, response.statusCode, response.body)
        return objectMapper.readTree(response.body)
    }

    private companion object {
        const val CSRF = "weakness-csrf"
    }
}

/**
 * Counts the SQL Hibernate prepares on HTTP request threads only, so background workers in the shared context do not
 * change a request's count.
 */
class RequestThreadStatementCounter : StatementInspector {
    override fun inspect(sql: String): String {
        if (Thread.currentThread().name.startsWith("http-")) count.incrementAndGet()
        return sql
    }

    /** The running total; tests reset it before the request they measure. */
    companion object {
        val count = AtomicInteger()
    }
}
