package com.chessprobe.integration.controller

import com.chessprobe.repository.ChessAccountRepository
import com.chessprobe.service.auth.EstablishedSession
import com.chessprobe.service.auth.IdentitySessionService
import com.chessprobe.service.auth.VerifiedIdentityClaims
import com.chessprobe.service.weakness.RecurringWeaknessDiscoveryService
import com.fasterxml.jackson.databind.ObjectMapper
import org.junit.jupiter.api.Test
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
import java.util.UUID
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull

/**
 * Issue #832: recurring discovery jobs fail closed across the real filter chain.
 *
 * Authenticated jobs are initiator-only (like import jobs). Guest jobs are reachable only with the
 * access token returned to the guest who started them, so a bare job UUID or a victim's username
 * grants nothing. Running jobs are created through the service so they stay `PROCESSING` and the
 * "rejected callers did not cancel" assertions cannot pass vacuously.
 */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
@ActiveProfiles("test")
class RecurringDiscoveryJobAccessIntegrationTest {
    @Autowired
    private lateinit var restTemplate: TestRestTemplate

    @Autowired
    private lateinit var identitySessionService: IdentitySessionService

    @Autowired
    private lateinit var discoveryService: RecurringWeaknessDiscoveryService

    @Autowired
    private lateinit var chessAccountRepository: ChessAccountRepository

    @Autowired
    private lateinit var objectMapper: ObjectMapper

    @Test
    fun `authenticated discovery job is visible and cancellable only by its initiator`() {
        val owner = session("owner")
        val sameAccountUser = session("same-account")
        val stranger = session("stranger")
        val username = "recurring-${UUID.randomUUID()}"
        val accountId = claim(owner, username)
        assertEquals(HttpStatus.OK, claimResponse(sameAccountUser, username).statusCode)

        val account = chessAccountRepository.findById(accountId).orElseThrow()
        val jobId = discoveryService.createRunningJob(account, initiatorUserId = owner.principal.appUserId).jobId
        val statusPath = "/api/weaknesses/recurring/jobs/$jobId"
        val cancelPath = "$statusPath/cancel"

        assertEquals(HttpStatus.UNAUTHORIZED, exchange(HttpMethod.GET, statusPath).statusCode)
        assertEquals(HttpStatus.UNAUTHORIZED, exchange(HttpMethod.GET, statusPath, secret = invalidSecret()).statusCode)
        assertEquals(HttpStatus.FORBIDDEN, exchange(HttpMethod.GET, statusPath, stranger.rawSecret).statusCode)
        assertEquals(HttpStatus.FORBIDDEN, exchange(HttpMethod.GET, statusPath, sameAccountUser.rawSecret).statusCode)
        assertEquals(HttpStatus.OK, exchange(HttpMethod.GET, statusPath, owner.rawSecret).statusCode)

        assertEquals(HttpStatus.UNAUTHORIZED, exchange(HttpMethod.POST, "$cancelPath?username=$username").statusCode)
        assertEquals(HttpStatus.UNAUTHORIZED, exchange(HttpMethod.POST, cancelPath, secret = invalidSecret()).statusCode)
        assertEquals(HttpStatus.FORBIDDEN, exchange(HttpMethod.POST, cancelPath, stranger.rawSecret).statusCode)
        assertEquals(HttpStatus.FORBIDDEN, exchange(HttpMethod.POST, cancelPath, sameAccountUser.rawSecret).statusCode)
        assertEquals("PROCESSING", jobStatus(statusPath, owner.rawSecret), "rejected callers must not cancel the job")

        val cancelled = exchange(HttpMethod.POST, cancelPath, owner.rawSecret)
        assertEquals(HttpStatus.OK, cancelled.statusCode, cancelled.body)
        assertEquals("CANCELLED", objectMapper.readTree(cancelled.body).path("status").asText())

        // Cancelling an already-finished job is a no-op success that reports its terminal state (#828).
        val again = exchange(HttpMethod.POST, cancelPath, owner.rawSecret)
        assertEquals(HttpStatus.OK, again.statusCode, again.body)
        assertEquals("CANCELLED", objectMapper.readTree(again.body).path("status").asText())
    }

    @Test
    fun `guest can start discovery and poll it with the returned token`() {
        val owner = session("guest-target-owner")
        val stranger = session("guest-stranger")
        val username = "guest-discovery-${UUID.randomUUID()}"
        claim(owner, username)

        val started =
            exchange(
                HttpMethod.POST,
                "/api/weaknesses/recurring/discover",
                body = """{"username":"$username","timeControls":["RAPID"]}""",
            )
        assertEquals(HttpStatus.ACCEPTED, started.statusCode, started.body)
        val startedJson = objectMapper.readTree(started.body)
        val token = startedJson.path("guestAccessToken").asText()
        assertFalse(token.isBlank(), "guest discovery must return an access token")
        val statusPath = "/api/weaknesses/recurring/jobs/${startedJson.path("jobId").asText()}"

        val polled = exchange(HttpMethod.GET, statusPath, guestToken = token)
        assertEquals(HttpStatus.OK, polled.statusCode, polled.body)
        assertFalse(objectMapper.readTree(polled.body).has("guestAccessToken"), "token is only returned at start")

        assertEquals(HttpStatus.UNAUTHORIZED, exchange(HttpMethod.GET, statusPath).statusCode)
        assertEquals(HttpStatus.UNAUTHORIZED, exchange(HttpMethod.GET, statusPath, guestToken = "wrong").statusCode)
        assertEquals(HttpStatus.FORBIDDEN, exchange(HttpMethod.GET, statusPath, stranger.rawSecret).statusCode)
        assertEquals(
            HttpStatus.OK,
            exchange(HttpMethod.GET, statusPath, owner.rawSecret).statusCode,
            "owner sees guest jobs on their account",
        )

        val guestResults = exchange(HttpMethod.GET, "/api/weaknesses/recurring?username=$username")
        assertEquals(HttpStatus.OK, guestResults.statusCode, "guests read discovery results by username")
    }

    @Test
    fun `guest can cancel only its own running job and only with its token`() {
        val owner = session("guest-cancel-owner")
        val username = "guest-cancel-${UUID.randomUUID()}"
        val account = chessAccountRepository.findById(claim(owner, username)).orElseThrow()
        val token = "guest-token-${UUID.randomUUID()}"
        val jobId = discoveryService.createRunningJob(account, guestAccessToken = token).jobId
        val statusPath = "/api/weaknesses/recurring/jobs/$jobId"
        val cancelPath = "$statusPath/cancel"

        assertEquals(HttpStatus.UNAUTHORIZED, exchange(HttpMethod.POST, "$cancelPath?username=$username").statusCode)
        assertEquals(HttpStatus.UNAUTHORIZED, exchange(HttpMethod.POST, cancelPath, guestToken = "wrong").statusCode)
        assertEquals(HttpStatus.FORBIDDEN, exchange(HttpMethod.POST, cancelPath, session("guest-cancel-stranger").rawSecret).statusCode)
        assertEquals("PROCESSING", jobStatus(statusPath, guestToken = token))

        val cancelled = exchange(HttpMethod.POST, cancelPath, guestToken = token)
        assertEquals(HttpStatus.OK, cancelled.statusCode, cancelled.body)
        assertEquals("CANCELLED", objectMapper.readTree(cancelled.body).path("status").asText())
    }

    @Test
    fun `a guest cannot lock the account owner out of discovery`() {
        val owner = session("lockout-owner")
        val username = "lockout-${UUID.randomUUID()}"
        val accountId = claim(owner, username)
        val account = chessAccountRepository.findById(accountId).orElseThrow()

        // Owner can cancel a running guest job on their account without its token.
        val guestJob = discoveryService.createRunningJob(account, guestAccessToken = "guest-${UUID.randomUUID()}")
        val cancelled = exchange(HttpMethod.POST, "/api/weaknesses/recurring/jobs/${guestJob.jobId}/cancel", owner.rawSecret)
        assertEquals(HttpStatus.OK, cancelled.statusCode, cancelled.body)

        // Owner starting discovery pre-empts a running guest job instead of getting 409.
        val blocking = discoveryService.createRunningJob(account, guestAccessToken = "guest-${UUID.randomUUID()}")
        val started =
            exchange(
                HttpMethod.POST,
                "/api/weaknesses/recurring/discover",
                owner.rawSecret,
                body = """{"accountId":"$accountId","timeControls":["RAPID"]}""",
            )
        assertEquals(HttpStatus.ACCEPTED, started.statusCode, started.body)
        assertEquals("CANCELLED", discoveryService.getJob(blocking.jobId)?.status)
    }

    @Test
    fun `anonymous callers receive 401 for unknown job ids instead of a lookup result`() {
        val path = "/api/weaknesses/recurring/jobs/${UUID.randomUUID()}"
        assertEquals(HttpStatus.UNAUTHORIZED, exchange(HttpMethod.GET, path).statusCode)
        assertEquals(HttpStatus.UNAUTHORIZED, exchange(HttpMethod.POST, "$path/cancel?username=anyone").statusCode)
        assertEquals(HttpStatus.UNAUTHORIZED, exchange(HttpMethod.GET, path, guestToken = "any").statusCode)
        assertEquals(HttpStatus.UNAUTHORIZED, exchange(HttpMethod.POST, "$path/cancel", guestToken = "any").statusCode)
    }

    @Test
    fun `cluster member positions require authentication and account ownership`() {
        val owner = session("cluster-owner")
        val stranger = session("cluster-stranger")
        val accountId = claim(owner, "cluster-${UUID.randomUUID()}")
        val path = "/api/weaknesses/recurring/${UUID.randomUUID()}/positions"

        assertEquals(HttpStatus.UNAUTHORIZED, exchange(HttpMethod.GET, path).statusCode)
        assertEquals(HttpStatus.UNAUTHORIZED, exchange(HttpMethod.GET, path, secret = invalidSecret()).statusCode)
        assertEquals(HttpStatus.FORBIDDEN, exchange(HttpMethod.GET, "$path?accountId=$accountId", stranger.rawSecret).statusCode)
        assertEquals(HttpStatus.NOT_FOUND, exchange(HttpMethod.GET, path, owner.rawSecret).statusCode)
        assertEquals(HttpStatus.NOT_FOUND, exchange(HttpMethod.GET, "$path?accountId=${UUID.randomUUID()}", owner.rawSecret).statusCode)
    }

    private fun jobStatus(
        statusPath: String,
        secret: String? = null,
        guestToken: String? = null,
    ): String {
        val response = exchange(HttpMethod.GET, statusPath, secret, guestToken)
        assertEquals(HttpStatus.OK, response.statusCode, response.body)
        return objectMapper.readTree(response.body).path("status").asText()
    }

    private fun claim(
        session: EstablishedSession,
        username: String,
    ): UUID {
        val response = claimResponse(session, username)
        assertEquals(HttpStatus.CREATED, response.statusCode, response.body)
        return UUID.fromString(assertNotNull(objectMapper.readTree(response.body).path("id").textValue()))
    }

    private fun claimResponse(
        session: EstablishedSession,
        username: String,
    ): ResponseEntity<String> =
        exchange(HttpMethod.POST, "/api/accounts", session.rawSecret, body = """{"platform":"CHESS_COM","username":"$username"}""")

    private fun exchange(
        method: HttpMethod,
        path: String,
        secret: String? = null,
        guestToken: String? = null,
        body: String? = null,
    ): ResponseEntity<String> {
        val csrf = "recurring-csrf"
        val cookies = mutableListOf("$CSRF_COOKIE=$csrf")
        if (secret != null) cookies += "CHESSPROBE_SESSION=$secret"
        val headers =
            HttpHeaders().apply {
                add(HttpHeaders.COOKIE, cookies.joinToString("; "))
                add(CSRF_HEADER, csrf)
                if (guestToken != null) add(GUEST_TOKEN_HEADER, guestToken)
                contentType = MediaType.APPLICATION_JSON
            }
        return restTemplate.exchange(path, method, HttpEntity(body, headers), String::class.java)
    }

    private fun invalidSecret() = "invalid-${UUID.randomUUID()}"

    private fun session(label: String): EstablishedSession {
        val subject = "$label-${UUID.randomUUID()}"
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

    private companion object {
        const val CSRF_COOKIE = "XSRF-TOKEN"
        const val CSRF_HEADER = "X-XSRF-TOKEN"
        const val GUEST_TOKEN_HEADER = "X-Discovery-Job-Token"
    }
}
