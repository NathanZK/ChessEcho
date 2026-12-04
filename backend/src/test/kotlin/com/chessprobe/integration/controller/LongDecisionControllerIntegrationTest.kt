package com.chessprobe.integration.controller

import com.chessprobe.AbstractIntegrationTest
import com.chessprobe.domain.AccountConnection
import com.chessprobe.domain.ChessAccount
import com.chessprobe.domain.DecisionSeverity
import com.chessprobe.domain.Game
import com.chessprobe.domain.Position
import com.chessprobe.domain.PositionOccurrence
import com.chessprobe.domain.TimeControl
import com.chessprobe.repository.GameRepository
import com.chessprobe.repository.PositionOccurrenceRepository
import com.chessprobe.repository.PositionRepository
import com.chessprobe.service.DecisionTimingPolicy
import com.chessprobe.service.auth.EstablishedSession
import com.chessprobe.service.auth.IdentitySessionService
import com.chessprobe.service.auth.VerifiedIdentityClaims
import com.fasterxml.jackson.databind.ObjectMapper
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Test
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.test.context.SpringBootTest
import org.springframework.boot.test.web.client.TestRestTemplate
import org.springframework.http.HttpEntity
import org.springframework.http.HttpHeaders
import org.springframework.http.HttpMethod
import org.springframework.http.HttpStatus
import org.springframework.http.ResponseEntity
import java.time.Instant
import java.util.UUID
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
class LongDecisionControllerIntegrationTest : AbstractIntegrationTest() {
    @Autowired
    private lateinit var restTemplate: TestRestTemplate

    @Autowired
    private lateinit var objectMapper: ObjectMapper

    @Autowired
    private lateinit var identitySessionService: IdentitySessionService

    @Autowired
    private lateinit var gameRepository: GameRepository

    @Autowired
    private lateinit var positionRepository: PositionRepository

    @Autowired
    private lateinit var occurrenceRepository: PositionOccurrenceRepository

    private val accountIds = mutableListOf<UUID>()
    private val connectionIds = mutableListOf<UUID>()
    private val gameIds = mutableListOf<UUID>()
    private val positionIds = mutableListOf<UUID>()
    private val occurrenceIds = mutableListOf<UUID>()

    @AfterEach
    fun tearDown() {
        occurrenceRepository.deleteAllById(occurrenceIds)
        gameRepository.deleteAllById(gameIds)
        positionRepository.deleteAllById(positionIds)
        accountConnectionRepository.deleteAllById(connectionIds)
        chessAccountRepository.deleteAllById(accountIds)
    }

    @Test
    fun `filters account time control and inclusive threshold then returns pages in stable order`() {
        val session = session()
        val selectedAccount = account("long-decisions", session)
        val otherAccount = account("other-long-decisions")
        val newest = addOccurrence(selectedAccount, "BULLET", 30_000, "2026-02-03T12:00:00Z", "newest")
        addOccurrence(selectedAccount, "BULLET", 29_999, "2026-02-04T12:00:00Z", "below-threshold")
        addOccurrence(selectedAccount, "BULLET", null, "2026-02-05T12:00:00Z", "missing-time")
        val other = addOccurrence(selectedAccount, "BULLET", 30_000, "2026-02-02T12:00:00Z", "second")
        addOccurrence(selectedAccount, "BLITZ", 90_000, "2026-02-06T12:00:00Z", "other-control")
        addOccurrence(otherAccount, "BULLET", 60_000, "2026-02-06T12:00:00Z", "other-account")

        val pageZero = get(selectedAccount.id, "BULLET", 30, session.rawSecret, page = 0, size = 0)
        assertEquals(HttpStatus.OK, pageZero.statusCode)
        val firstBody = objectMapper.readTree(pageZero.body)
        assertEquals(2, firstBody["totalElements"].intValue())
        assertEquals(2, firstBody["totalPages"].intValue())
        assertEquals(0, firstBody["page"].intValue())
        assertEquals(1, firstBody["size"].intValue())
        assertTrue(firstBody["hasNext"].booleanValue())
        val (first, second) = listOf(newest, other).sortedBy { it.id.toString() }
        assertEquals(first.id.toString(), firstBody["content"][0]["id"].textValue())
        assertEquals(30_000, firstBody["content"][0]["decisionTimeMs"].longValue())
        assertEquals(first.position.id.toString(), firstBody["content"][0]["positionId"].textValue())
        assertEquals("WHITE", firstBody["content"][0]["playerColor"].textValue())
        assertEquals(1, firstBody["content"][0]["plyNumber"].intValue())
        assertEquals("Nf3", firstBody["content"][0]["movePlayed"].textValue())
        assertEquals("BULLET", firstBody["content"][0]["timeControl"].textValue())
        assertEquals(first.game.platformGameId, firstBody["content"][0]["platformGameId"].textValue())
        assertEquals(first.game.id.toString(), firstBody["content"][0]["gameId"].textValue())
        assertEquals(first.game.blackUsername, firstBody["content"][0]["opponentUsername"].textValue())
        assertEquals(first.position.fen, firstBody["content"][0]["fen"].textValue())
        assertEquals("CRITICAL", firstBody["content"][0]["severity"].textValue())

        val pageOne = get(selectedAccount.id, "BULLET", 30, session.rawSecret, page = 1, size = 1)
        val secondBody = objectMapper.readTree(pageOne.body)
        assertEquals(second.id.toString(), secondBody["content"][0]["id"].textValue())
        assertFalse(secondBody["hasNext"].booleanValue())

        val empty = get(selectedAccount.id, "BULLET", 31, session.rawSecret)
        assertEquals(0, objectMapper.readTree(empty.body)["totalElements"].intValue())

        val singleOccurrence = get(selectedAccount.id, "BLITZ", 90, session.rawSecret)
        val singleBody = objectMapper.readTree(singleOccurrence.body)
        assertEquals(1, singleBody["totalElements"].intValue())
        assertEquals(1, singleBody["content"].size())
    }

    @Test
    fun `requires authentication and validates time control threshold and page`() {
        val session = session()
        val account = account("long-decision-validation", session)
        val authenticatedHeaders = HttpHeaders().apply { add(HttpHeaders.COOKIE, "CHESSPROBE_SESSION=${session.rawSecret}") }
        val missingThreshold =
            restTemplate.exchange(
                "/api/positions/long-decisions?accountId=${account.id}&timeControl=BULLET",
                HttpMethod.GET,
                HttpEntity<Void>(authenticatedHeaders),
                String::class.java,
            )

        assertEquals(HttpStatus.UNAUTHORIZED, get(account.id, "BULLET", 30).statusCode)
        assertEquals(HttpStatus.BAD_REQUEST, missingThreshold.statusCode)
        assertEquals(HttpStatus.BAD_REQUEST, get(account.id, "DAILY", 30, session.rawSecret).statusCode)
        assertEquals(HttpStatus.BAD_REQUEST, get(account.id, "BULLET", 0, session.rawSecret).statusCode)
        assertEquals(HttpStatus.BAD_REQUEST, get(account.id, "BULLET", 30, session.rawSecret, page = -1).statusCode)
    }

    @Test
    fun `minSeverity returns that band and worse`() {
        val session = session()
        val account = account("min-severity", session)
        // Rapid bands start at 30 s (Minor), 60 s (Significant) and 120 s (Critical).
        addOccurrence(account, "RAPID", 10_000L, null, "no-concern")
        val minor = addOccurrence(account, "RAPID", 30_000L, null, "minor")
        val significant = addOccurrence(account, "RAPID", 60_000L, null, "significant")
        val critical = addOccurrence(account, "RAPID", 120_000L, null, "critical")

        fun ids(minSeverity: String) = ids(get(account.id, "RAPID", severity = minSeverity, secret = session.rawSecret))

        assertEquals(listOf(critical, significant, minor).map { it.id.toString() }, ids("MINOR"))
        assertEquals(listOf(critical, significant).map { it.id.toString() }, ids("SIGNIFICANT"))
        assertEquals(listOf(critical).map { it.id.toString() }, ids("CRITICAL"))

        // A minimum duration narrows the same list further.
        val narrowed = get(account.id, "RAPID", severity = "MINOR", minDurationSeconds = 60, secret = session.rawSecret)
        assertEquals(listOf(critical, significant).map { it.id.toString() }, ids(narrowed))

        for (rejected in listOf("NO_CONCERN", "UNKNOWN", "LOW")) {
            val response = get(account.id, "RAPID", severity = rejected, secret = session.rawSecret)
            assertEquals(HttpStatus.BAD_REQUEST, response.statusCode, rejected)
            assertEquals("VALIDATION_ERROR", objectMapper.readTree(response.body)["error"].textValue(), rejected)
        }
    }

    @Test
    fun `without a time control each decision is judged by its own speed`() {
        val session = session()
        val account = account("all-speeds", session)
        val bullet = addOccurrence(account, "BULLET", 40_000L, null, "bullet")
        val blitz = addOccurrence(account, "BLITZ", 40_000L, null, "blitz")
        val rapid = addOccurrence(account, "RAPID", 40_000L, null, "rapid")
        val standard = addOccurrence(account, "STANDARD", 190_000L, null, "standard")
        addOccurrence(account, "DAILY", 400_000L, null, "daily")
        addOccurrence(account, "CORRESPONDENCE", 400_000L, null, "unknown")
        val untimed = saveGame(account, "untimed-${UUID.randomUUID()}", null, null)
        addOccurrence(account, "RAPID", 400_000L, null, "untimed", existingGame = untimed)

        val response = get(account.id, null, severity = "MINOR", secret = session.rawSecret)

        val rows =
            objectMapper.readTree(response.body)["content"].map {
                listOf(it["id"].textValue(), it["timeControl"].textValue(), it["severity"].textValue())
            }
        assertEquals(
            listOf(
                listOf(bullet.id.toString(), "BULLET", "CRITICAL"),
                listOf(blitz.id.toString(), "BLITZ", "SIGNIFICANT"),
                listOf(standard.id.toString(), "CLASSICAL", "SIGNIFICANT"),
                listOf(rapid.id.toString(), "RAPID", "MINOR"),
            ),
            rows,
        )
        val classical = get(account.id, "CLASSICAL", severity = "MINOR", secret = session.rawSecret)
        assertEquals(listOf(standard.id.toString()), ids(classical))
    }

    @Test
    fun `orders by severity then share of the speed's Critical threshold then id across pages`() {
        val session = session()
        val account = account("cross-speed-order", session)
        val rapidDouble = addOccurrence(account, "RAPID", 240_000L, null, "rapid-2.0")
        val tied =
            listOf(
                addOccurrence(account, "BULLET", 30_000L, null, "bullet-1.5"),
                addOccurrence(account, "BLITZ", 90_000L, null, "blitz-1.5"),
            ).sortedBy { it.id.toString() }
        val classicalCritical = addOccurrence(account, "CLASSICAL", 330_000L, null, "classical-1.1")
        // Rapid at 0.55 of Critical is Significant; Classical at 0.57 is still Minor.
        val rapidSignificant = addOccurrence(account, "RAPID", 66_000L, null, "rapid-significant")
        val classicalMinor = addOccurrence(account, "CLASSICAL", 170_000L, null, "classical-minor")
        val noConcern = addOccurrence(account, "BLITZ", 14_000L, null, "no-concern")
        val expected =
            (listOf(rapidDouble) + tied + listOf(classicalCritical, rapidSignificant, classicalMinor, noConcern))
                .map { it.id.toString() }

        // A duration filter alone also returns NO_CONCERN, after MINOR.
        val paged =
            (0..3).flatMap { page ->
                ids(get(account.id, null, thresholdSeconds = 10, page = page, size = 2, secret = session.rawSecret))
            }

        assertEquals(expected, paged)
    }

    @Test
    fun `the query bands every speed's exact boundaries as the policy classifies them`() {
        val session = session()
        val account = account("band-boundaries", session)
        val policy = DecisionTimingPolicy()
        val thresholds = policy.speedThresholds()
        val severityById =
            mapOf(
                TimeControl.BULLET to thresholds.bullet,
                TimeControl.BLITZ to thresholds.blitz,
                TimeControl.RAPID to thresholds.rapid,
                TimeControl.CLASSICAL to thresholds.classical,
            ).flatMap { (speed, bands) ->
                listOf(bands.minorMs, bands.significantMs, bands.criticalMs)
                    .flatMap { listOf(it - 1, it) }
                    .map { ms ->
                        val occurrence = addOccurrence(account, speed.name, ms, null, "$speed-$ms")
                        occurrence.id.toString() to policy.classify(speed, ms)
                    }
            }.toMap()

        for (minimum in listOf(DecisionSeverity.MINOR, DecisionSeverity.SIGNIFICANT, DecisionSeverity.CRITICAL)) {
            val response = get(account.id, null, severity = minimum.name, size = 100, secret = session.rawSecret)

            assertEquals(severityById.filterValues { it >= minimum }.keys, ids(response).toSet(), minimum.name)
        }
    }

    @Test
    fun `only the connected owner can read an account's long decisions`() {
        val session = session()
        val own = account("own", session)
        val foreign = account("foreign", session())

        assertEquals(HttpStatus.OK, get(own.id, null, 30, session.rawSecret).statusCode)
        assertEquals(HttpStatus.FORBIDDEN, get(foreign.id, null, 30, session.rawSecret).statusCode)
        assertEquals(HttpStatus.UNAUTHORIZED, get(own.id, null, 30).statusCode)
        assertEquals(HttpStatus.NOT_FOUND, get(UUID.randomUUID(), null, 30, session.rawSecret).statusCode)
    }

    @Test
    fun `minDurationSeconds takes precedence over thresholdSeconds in controller`() {
        val session = session()
        val account = account("precedence-test", session)
        addOccurrence(account, "RAPID", 20_000L, "2026-02-01T10:00:00Z", "under-min")
        val match = addOccurrence(account, "RAPID", 35_000L, "2026-02-01T12:00:00Z", "above-min")

        // minDurationSeconds=30 should override thresholdSeconds=10
        val response =
            get(
                accountId = account.id,
                timeControl = "RAPID",
                thresholdSeconds = 10,
                minDurationSeconds = 30,
                secret = session.rawSecret,
            )
        assertEquals(HttpStatus.OK, response.statusCode)
        val body = objectMapper.readTree(response.body)
        assertEquals(1, body["totalElements"].intValue())
        assertEquals(match.id.toString(), body["content"][0]["id"].textValue())
    }

    @Test
    fun `returns 400 when minDurationSeconds thresholdSeconds and minSeverity are all absent`() {
        val session = session()
        val account = account("missing-all-thresholds", session)

        val response =
            get(
                accountId = account.id,
                timeControl = "RAPID",
                secret = session.rawSecret,
            )
        assertEquals(HttpStatus.BAD_REQUEST, response.statusCode)
        val bodyText = response.body.orEmpty()
        assertTrue(
            bodyText.contains("At least one of minSeverity, minDurationSeconds, or thresholdSeconds is required"),
            "Expected bad request message to mention minSeverity or thresholds, got: $response",
        )
    }

    private fun saveGame(
        account: ChessAccount,
        platformGameId: String,
        playedAt: String?,
        timeControl: String? = "rapid",
    ): Game =
        gameRepository
            .save(
                Game(
                    chessAccount = account,
                    platformGameId = platformGameId,
                    pgn = "[Result \"*\"]",
                    timeControl = timeControl,
                    playedAt = playedAt?.let { Instant.parse(it) },
                    whiteUsername = account.username,
                    blackUsername = "opponent-test",
                ),
            ).also { gameIds.add(it.id) }

    private fun session() =
        identitySessionService.establishSession(
            VerifiedIdentityClaims(
                issuer = "integration-test",
                subject = "long-decisions-${UUID.randomUUID()}",
                emailSnapshot = "long-decisions-${UUID.randomUUID()}@example.test",
                emailVerified = true,
            ),
            devPrincipal = false,
        )

    private fun account(
        username: String,
        owner: EstablishedSession? = null,
    ): ChessAccount {
        val account = createTestAccount(username = "$username-${UUID.randomUUID()}").also { accountIds.add(it.id) }
        owner?.let {
            val user = appUserRepository.findById(it.principal.appUserId).orElseThrow()
            connectionIds.add(accountConnectionRepository.save(AccountConnection(appUser = user, chessAccount = account)).id)
        }
        return account
    }

    private fun ids(response: ResponseEntity<String>): List<String> {
        assertEquals(HttpStatus.OK, response.statusCode)
        return objectMapper.readTree(response.body)["content"].map { it["id"].textValue() }
    }

    private fun addOccurrence(
        account: ChessAccount,
        timeControl: String,
        decisionTimeMs: Long?,
        playedAt: String?,
        suffix: String,
        plyNumber: Int = 1,
        platformGameId: String? = null,
        existingGame: Game? = null,
    ): PositionOccurrence {
        val game =
            existingGame ?: gameRepository
                .save(
                    Game(
                        chessAccount = account,
                        platformGameId = platformGameId ?: "$suffix-${UUID.randomUUID()}",
                        pgn = "[Result \"*\"]",
                        timeControl = timeControl.lowercase(),
                        playedAt = playedAt?.let { Instant.parse(it) },
                        whiteUsername = account.username,
                        blackUsername = "opponent-$suffix",
                    ),
                ).also { gameIds.add(it.id) }
        val position =
            positionRepository
                .save(
                    Position(
                        hash = UUID.randomUUID().toString(),
                        fen = "8/8/8/8/8/8/8/8 w - -",
                    ),
                ).also { positionIds.add(it.id) }
        return occurrenceRepository
            .save(
                PositionOccurrence(
                    game = game,
                    position = position,
                    chessAccount = account,
                    plyNumber = plyNumber,
                    movePlayed = "Nf3",
                    playerColor = "WHITE",
                    decisionTimeMs = decisionTimeMs,
                ),
            ).also { occurrenceIds.add(it.id) }
    }

    private fun get(
        accountId: UUID,
        timeControl: String?,
        thresholdSeconds: Int? = null,
        secret: String? = null,
        page: Int? = null,
        size: Int? = null,
        minDurationSeconds: Int? = null,
        severity: String? = null,
    ): ResponseEntity<String> {
        val query = StringBuilder("/api/positions/long-decisions?accountId=$accountId")
        if (timeControl != null) query.append("&timeControl=$timeControl")
        if (minDurationSeconds != null) query.append("&minDurationSeconds=$minDurationSeconds")
        if (thresholdSeconds != null) query.append("&thresholdSeconds=$thresholdSeconds")
        if (severity != null) query.append("&minSeverity=$severity")
        if (page != null) query.append("&page=$page")
        if (size != null) query.append("&size=$size")

        return restTemplate.exchange(
            query.toString(),
            HttpMethod.GET,
            HttpEntity<Void>(
                HttpHeaders().apply {
                    secret?.let { add(HttpHeaders.COOKIE, "CHESSPROBE_SESSION=$it") }
                },
            ),
            String::class.java,
        )
    }
}
