package com.chessprobe.controller

import com.chessprobe.config.SessionCookieProperties
import com.chessprobe.domain.AppUser
import com.chessprobe.dto.LoginRequest
import com.chessprobe.dto.RegistrationRequest
import com.chessprobe.service.auth.AuthenticatedPrincipal
import com.chessprobe.service.auth.EstablishedSession
import com.chessprobe.service.auth.InvalidCredentialsException
import com.chessprobe.service.auth.LocalAuthentication
import com.chessprobe.service.auth.LocalCredentialService
import com.chessprobe.service.auth.TooManyAuthAttemptsException
import com.chessprobe.web.AuthRateLimiter
import com.chessprobe.web.SessionCookieWriter
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.assertThrows
import org.mockito.kotlin.any
import org.mockito.kotlin.mock
import org.mockito.kotlin.times
import org.mockito.kotlin.verify
import org.mockito.kotlin.whenever
import org.springframework.http.MediaType
import org.springframework.test.web.servlet.ResultActions
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post
import org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath
import org.springframework.test.web.servlet.result.MockMvcResultMatchers.status
import org.springframework.test.web.servlet.setup.MockMvcBuilders
import java.time.Clock
import java.time.Duration
import java.time.Instant
import java.time.ZoneOffset

/** #862: login and registration are refused with 429 once a per-email or per-client threshold is reached. */
class AuthControllerRateLimitTest {
    private val properties =
        SessionCookieProperties(
            cookie = SessionCookieProperties.Cookie(secure = false),
            rateLimit = SessionCookieProperties.RateLimit(maxAttemptsPerEmail = 3, maxAttemptsPerClient = 6, window = WINDOW),
        )
    private val clock = MutableClock()
    private val credentials: LocalCredentialService = mock()
    private val limiter = AuthRateLimiter(properties, clock)
    private val mockMvc =
        MockMvcBuilders
            .standaloneSetup(AuthController(credentials, SessionCookieWriter(properties), limiter))
            .setControllerAdvice(GlobalExceptionHandler())
            .build()

    init {
        whenever(credentials.login(any())).thenAnswer { invocation ->
            val request = invocation.getArgument<LoginRequest>(0)
            if (request.password != CORRECT_PASSWORD) throw InvalidCredentialsException()
            authenticated(request.email)
        }
        whenever(credentials.register(any())).thenAnswer { authenticated(it.getArgument<RegistrationRequest>(0).email) }
    }

    @Test
    fun `repeated failed logins for one email are refused with 429 after the threshold`() {
        repeat(3) { login("victim@example.com", "guess-$it", client = "10.0.0.$it").andExpect(status().isUnauthorized) }

        login("victim@example.com", "guess-4", client = "10.0.0.9")
            .andExpect(status().isTooManyRequests)
            .andExpect(jsonPath("$.error").value("TOO_MANY_AUTH_ATTEMPTS"))
        verify(credentials, times(3)).login(any())
    }

    @Test
    fun `the email lockout ignores letter case and surrounding whitespace`() {
        repeat(3) { login("victim@example.com", "guess-$it").andExpect(status().isUnauthorized) }

        login("  VICTIM@Example.com ", "guess-4").andExpect(status().isTooManyRequests)
    }

    @Test
    fun `repeated failed logins from one client across emails are refused with 429 after the threshold`() {
        repeat(6) { login("user$it@example.com", "wrong").andExpect(status().isUnauthorized) }

        login("fresh@example.com", CORRECT_PASSWORD).andExpect(status().isTooManyRequests)
    }

    @Test
    fun `successful login still works for another email during an email lockout`() {
        repeat(3) { login("victim@example.com", "guess-$it").andExpect(status().isUnauthorized) }
        login("victim@example.com", CORRECT_PASSWORD).andExpect(status().isTooManyRequests)

        login("someone-else@example.com", CORRECT_PASSWORD).andExpect(status().isOk)
    }

    @Test
    fun `interleaving successful logins with failures from one client still trips the client limit`() {
        repeat(3) {
            login("me@example.com", CORRECT_PASSWORD).andExpect(status().isOk)
            login("target$it@example.com", "guess").andExpect(status().isUnauthorized)
        }

        login("me@example.com", CORRECT_PASSWORD).andExpect(status().isTooManyRequests)
    }

    @Test
    fun `a locked-out client sending fresh emails adds no tracked keys`() {
        repeat(6) { login("user$it@example.com", "wrong").andExpect(status().isUnauthorized) }
        val tracked = limiter.trackedKeyCount

        repeat(20) { login("fresh$it@example.com", "wrong").andExpect(status().isTooManyRequests) }

        assertEquals(tracked, limiter.trackedKeyCount)
    }

    @Test
    fun `an over-long email is rejected before it reaches the limiter`() {
        val longEmail = "a".repeat(250) + "@x.io"

        login(longEmail, "wrong").andExpect(status().isBadRequest)
        register(longEmail).andExpect(status().isBadRequest)

        assertEquals(0, limiter.trackedKeyCount)
    }

    @Test
    fun `new keys are refused once the tracked-key cap is reached`() {
        val roomy =
            AuthRateLimiter(
                SessionCookieProperties(rateLimit = SessionCookieProperties.RateLimit(window = WINDOW)),
                clock,
            )
        repeat(AuthRateLimiter.MAX_TRACKED_KEYS / 2) { roomy.acquire("login", "user$it@example.com", "10.1.$it") }

        assertThrows<TooManyAuthAttemptsException> { roomy.acquire("login", "new@example.com", "10.9.9.9") }
        assertEquals(AuthRateLimiter.MAX_TRACKED_KEYS, roomy.trackedKeyCount)
    }

    @Test
    fun `successful logins do not count toward the email threshold`() {
        repeat(5) { login("regular@example.com", CORRECT_PASSWORD).andExpect(status().isOk) }
    }

    @Test
    fun `the lockout ends once the window has passed`() {
        repeat(3) { login("victim@example.com", "guess-$it").andExpect(status().isUnauthorized) }
        login("victim@example.com", CORRECT_PASSWORD).andExpect(status().isTooManyRequests)

        clock.advance(WINDOW.plusSeconds(1))

        login("victim@example.com", CORRECT_PASSWORD).andExpect(status().isOk)
    }

    @Test
    fun `repeated registrations from one client are refused with 429 after the threshold`() {
        repeat(6) { register("new$it@example.com").andExpect(status().isCreated) }

        register("another@example.com")
            .andExpect(status().isTooManyRequests)
            .andExpect(jsonPath("$.error").value("TOO_MANY_AUTH_ATTEMPTS"))
        verify(credentials, times(6)).register(any())
    }

    @Test
    fun `repeated registrations for one email are refused with 429 after the threshold`() {
        repeat(3) { register("same@example.com", client = "10.0.1.$it") }

        register("same@example.com", client = "10.0.1.9").andExpect(status().isTooManyRequests)
    }

    private fun login(
        email: String,
        password: String,
        client: String = "10.0.0.1",
    ): ResultActions = postJson("/api/login", """{"email":"$email","password":"$password"}""", client)

    private fun register(
        email: String,
        client: String = "10.0.0.1",
    ): ResultActions = postJson("/api/register", """{"email":"$email","password":"$CORRECT_PASSWORD"}""", client)

    private fun postJson(
        path: String,
        body: String,
        client: String,
    ): ResultActions =
        mockMvc.perform(
            post(path)
                .contentType(MediaType.APPLICATION_JSON)
                .content(body)
                .with { it.apply { remoteAddr = client } },
        )

    private fun authenticated(email: String): LocalAuthentication {
        val user = AppUser(email = email.trim().lowercase())
        return LocalAuthentication(
            user = user,
            session =
                EstablishedSession(
                    rawSecret = "secret",
                    idleExpiresAt = clock.instant().plusSeconds(60),
                    absoluteExpiresAt = clock.instant().plusSeconds(60),
                    principal = AuthenticatedPrincipal(user.id, devPrincipal = false),
                ),
        )
    }

    private class MutableClock(
        private var now: Instant = Instant.parse("2026-01-01T00:00:00Z"),
    ) : Clock() {
        fun advance(duration: Duration) {
            now = now.plus(duration)
        }

        override fun instant(): Instant = now

        override fun getZone(): ZoneOffset = ZoneOffset.UTC

        override fun withZone(zone: java.time.ZoneId?): Clock = this
    }

    private companion object {
        const val CORRECT_PASSWORD = "correct horse battery staple"
        val WINDOW: Duration = Duration.ofMinutes(15)
    }
}
