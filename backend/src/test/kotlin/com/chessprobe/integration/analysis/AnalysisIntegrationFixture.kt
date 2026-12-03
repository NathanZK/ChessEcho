package com.chessprobe.integration.analysis

import com.chessprobe.AbstractIntegrationTest
import com.chessprobe.domain.ChessAccount
import com.chessprobe.domain.Game
import com.chessprobe.repository.GameRepository
import com.chessprobe.service.AccountAnalysisQueue
import com.chessprobe.service.EvalScore
import com.chessprobe.service.GameParserService
import com.chessprobe.service.PositionAnalysis
import com.chessprobe.service.StockfishService
import com.chessprobe.service.UserPositionStatsBatchService
import com.chessprobe.service.auth.EstablishedSession
import com.chessprobe.service.auth.IdentitySessionService
import com.chessprobe.service.auth.VerifiedIdentityClaims
import com.chessprobe.service.similarity.SimilarityConcurrencyManager
import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.BeforeEach
import org.mockito.kotlin.any
import org.mockito.kotlin.doAnswer
import org.mockito.kotlin.whenever
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.test.context.SpringBootTest
import org.springframework.boot.test.mock.mockito.MockBean
import org.springframework.boot.test.web.client.TestRestTemplate
import org.springframework.http.HttpEntity
import org.springframework.http.HttpHeaders
import org.springframework.http.HttpMethod
import org.springframework.http.MediaType
import org.springframework.http.ResponseEntity
import org.springframework.test.context.ActiveProfiles
import org.springframework.test.context.TestPropertySource
import java.time.Instant
import java.util.UUID
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Semaphore
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread

/**
 * Real HTTP, PostgreSQL and analysis services; only the engine process is replaced. A position's best move scores
 * +100 cp and a played move scores [scores] (default +100, so no loss).
 */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
@ActiveProfiles("test")
@TestPropertySource(properties = ["chess.analysis.min-occurrences=2", "chessprobe.analysis.capacity-wait-ms=300"])
abstract class AnalysisIntegrationFixture : AbstractIntegrationTest() {
    @Autowired
    protected lateinit var restTemplate: TestRestTemplate

    @Autowired
    protected lateinit var objectMapper: ObjectMapper

    @Autowired
    protected lateinit var gameRepository: GameRepository

    @Autowired
    protected lateinit var gameParserService: GameParserService

    @Autowired
    private lateinit var statsService: UserPositionStatsBatchService

    @Autowired
    private lateinit var identitySessionService: IdentitySessionService

    @Autowired
    protected lateinit var queue: AccountAnalysisQueue

    @Autowired
    private lateinit var permits: SimilarityConcurrencyManager

    @MockBean
    protected lateinit var stockfishService: StockfishService

    protected val scores = mutableMapOf<String, Int>()

    /** FENs the engine was asked about, in order. */
    protected val engineCalls = CopyOnWriteArrayList<String>()

    /** When set, every engine call takes one permit from it before answering. */
    @Volatile
    protected var gate: Semaphore? = null

    @Volatile
    protected var engineFails = false

    /** The engine fails only for searches that include this move. */
    @Volatile
    protected var failingMove: String? = null

    private val accounts = mutableListOf<ChessAccount>()
    private val userIds = mutableListOf<UUID>()
    private val hashes = mutableSetOf<String>()

    @BeforeEach
    fun stubEngine() {
        scores.clear()
        engineCalls.clear()
        gate = null
        engineFails = false
        failingMove = null
        jdbcTemplate.update("DELETE FROM engine_analysis")
        doAnswer { emptyList<Any>() }.whenever(stockfishService).analyzeMultiPv(any(), any(), any())
        doAnswer { invocation ->
            val fen = invocation.getArgument<String>(0)
            val moves = invocation.getArgument<List<String>>(2)
            engineCalls.add(fen)
            gate?.let { check(it.tryAcquire(20, TimeUnit.SECONDS)) { "gate never opened" } }
            check(!engineFails && failingMove !in moves) { "simulated engine failure" }
            moves.associateWith { PositionAnalysis(it, EvalScore(scores[it] ?: BEST_CP, null)) } +
                ("baseline" to PositionAnalysis("best", EvalScore(BEST_CP, null)))
        }.whenever(stockfishService).analyze(any(), any(), any())
    }

    @AfterEach
    fun cleanUp() {
        gate?.release(RELEASE_ALL)
        accounts.forEach { awaitIdle(it) }
        accounts.forEach { cleanTenantData(accountId = it.id) }
        userIds.forEach { cleanTenantData(userId = it) }
        hashes.forEach { jdbcTemplate.update("DELETE FROM position WHERE hash = ?", it) }
        accounts.clear()
        userIds.clear()
        hashes.clear()
    }

    // ── data ─────────────────────────────────────────────────────────────

    protected fun account(): ChessAccount = createTestAccount().also(accounts::add)

    protected fun owner(account: ChessAccount): EstablishedSession {
        val session = session()
        jdbcTemplate.update(
            "INSERT INTO account_connection (id, app_user_id, chess_account_id) VALUES (gen_random_uuid(), ?, ?)",
            session.principal.appUserId,
            account.id,
        )
        return session
    }

    protected fun session(): EstablishedSession {
        val subject = "analysis-${UUID.randomUUID()}"
        return identitySessionService
            .establishSession(
                VerifiedIdentityClaims(
                    issuer = "integration-test",
                    subject = subject,
                    emailSnapshot = "$subject@example.test",
                    emailVerified = true,
                ),
                devPrincipal = false,
            ).also { userIds.add(it.principal.appUserId) }
    }

    /** Imports one game as the importer would: the game, its occurrences and the position stats. */
    protected fun game(
        account: ChessAccount,
        moves: String = RUY_LOPEZ,
        asWhite: Boolean = true,
        result: String = "win",
        tags: String = "",
        playedAt: Instant = Instant.parse("2026-01-01T10:00:00Z"),
    ): Game {
        val white = if (asWhite) account.username else "opponent"
        val black = if (asWhite) "opponent" else account.username
        val pgn = "[White \"$white\"]\n[Black \"$black\"]\n$tags\n$moves *"
        val game =
            gameRepository.save(
                Game(
                    chessAccount = account,
                    platformGameId = UUID.randomUUID().toString(),
                    pgn = pgn,
                    timeControl = "blitz",
                    playedAt = playedAt,
                    result = result,
                    whiteUsername = white,
                    blackUsername = black,
                ),
            )
        hashes.addAll(
            gameParserService
                .replay(game, account.username)
                ?.plies
                .orEmpty()
                .map { GameParserService.generateHash(it.fen) },
        )
        statsService.updateUserPositionStats(account, gameParserService.parseAndSavePositions(listOf(game)))
        return game
    }

    /** Hands an account created outside [account] to the cleanup, with the positions of its games. */
    protected fun track(account: ChessAccount) {
        accounts.add(account)
        hashes.addAll(
            gameRepository
                .findAllByChessAccountOrderByPlayedAtDesc(account)
                .flatMap { gameParserService.replay(it, account.username)?.plies.orEmpty() }
                .map { GameParserService.generateHash(it.fen) },
        )
    }

    protected fun awaitIdle(account: ChessAccount) = await("jobs of ${account.id} to finish") { queue.keys(account.id).isEmpty() }

    protected fun await(
        what: String,
        condition: () -> Boolean,
    ) {
        val deadline = System.currentTimeMillis() + AWAIT_MS
        while (!condition()) {
            check(System.currentTimeMillis() < deadline) { "Timed out waiting for $what" }
            Thread.sleep(POLL_MS)
        }
    }

    /** Takes every engine permit until the returned handle is closed. */
    protected fun holdAllPermits(): AutoCloseable {
        val release = CountDownLatch(1)
        val holders =
            (1..2).map {
                val held = CountDownLatch(1)
                val holder =
                    thread {
                        permits.withPermitOrFallback(
                            onPermitAcquired = {
                                held.countDown()
                                release.await(20, TimeUnit.SECONDS)
                            },
                            onCapacityExceeded = { held.countDown() },
                        )
                    }
                check(held.await(5, TimeUnit.SECONDS))
                holder
            }
        return AutoCloseable {
            release.countDown()
            holders.forEach { it.join() }
        }
    }

    // ── HTTP ─────────────────────────────────────────────────────────────

    protected fun get(
        path: String,
        session: EstablishedSession? = null,
        token: String? = null,
    ): ResponseEntity<String> = exchange(HttpMethod.GET, path, session, token, null)

    protected fun post(
        path: String,
        body: Any? = null,
        session: EstablishedSession? = null,
        token: String? = null,
        csrf: Boolean = true,
    ): ResponseEntity<String> = exchange(HttpMethod.POST, path, session, token, body, csrf)

    private fun exchange(
        method: HttpMethod,
        path: String,
        session: EstablishedSession?,
        token: String?,
        body: Any?,
        csrf: Boolean = true,
    ): ResponseEntity<String> {
        val cookies = mutableListOf("XSRF-TOKEN=csrf")
        session?.let { cookies += "CHESSPROBE_SESSION=${it.rawSecret}" }
        val headers = HttpHeaders()
        headers.add(HttpHeaders.COOKIE, cookies.joinToString("; "))
        if (csrf) headers.add("X-XSRF-TOKEN", "csrf")
        token?.let { headers.add("X-Analysis-Token", it) }
        headers.contentType = MediaType.APPLICATION_JSON
        val json = body?.let(objectMapper::writeValueAsString)
        return restTemplate.exchange(path, method, HttpEntity(json, headers), String::class.java)
    }

    protected fun ResponseEntity<String>.json(): JsonNode = objectMapper.readTree(requireNotNull(body))

    protected companion object {
        const val BEST_CP = 100
        const val RELEASE_ALL = 10_000
        const val AWAIT_MS = 10_000L
        const val POLL_MS = 20L

        // White to move at plies 1 (never recorded), 3 and 5.
        const val RUY_LOPEZ = "1. e4 e5 2. Nf3 Nc6 3. Bb5 a6"
        const val QUEENS_GAMBIT = "1. d4 d5 2. c4 e6 3. Nc3 Nf6"
        const val SICILIAN = "1. e4 c5 2. Nc3 Nc6 3. g3 g6"
    }
}
