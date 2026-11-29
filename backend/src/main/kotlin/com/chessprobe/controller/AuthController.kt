package com.chessprobe.controller

import com.chessprobe.dto.AuthResponse
import com.chessprobe.dto.LoginRequest
import com.chessprobe.dto.RegistrationRequest
import com.chessprobe.service.auth.LocalCredentialService
import com.chessprobe.web.AuthRateLimiter
import com.chessprobe.web.SessionCookieWriter
import jakarta.servlet.http.HttpServletRequest
import jakarta.servlet.http.HttpServletResponse
import jakarta.validation.Valid
import org.springframework.http.HttpStatus
import org.springframework.http.ResponseEntity
import org.springframework.web.bind.annotation.PostMapping
import org.springframework.web.bind.annotation.RequestBody
import org.springframework.web.bind.annotation.RequestMapping
import org.springframework.web.bind.annotation.RestController

/**
 * Local email/password sign-up and sign-in. Both endpoints need the CSRF header (403 otherwise), and on
 * success set the `HttpOnly` session cookie; the session secret never appears in the body. Emails are
 * trimmed and lower-cased before lookup.
 */
@RestController
@RequestMapping("/api")
class AuthController(
    private val localCredentialService: LocalCredentialService,
    private val sessionCookieWriter: SessionCookieWriter,
    private val authRateLimiter: AuthRateLimiter,
) {
    /**
     * Creates a user with a local credential and signs them in, returning 201.
     *
     * 400 `VALIDATION_ERROR` for an invalid email or a password outside 8..200 characters; 409
     * `REGISTRATION_CONFLICT` if the email is already registered.
     */
    @PostMapping("/register")
    fun register(
        @Valid @RequestBody request: RegistrationRequest,
        httpRequest: HttpServletRequest,
        response: HttpServletResponse,
    ): ResponseEntity<AuthResponse> {
        // Every registration counts: each one runs two password hashes.
        authRateLimiter.acquire(REGISTER, request.email, httpRequest.remoteAddr)
        val result = localCredentialService.register(request)
        sessionCookieWriter.writeSessionCookie(response, result.session)
        return ResponseEntity
            .status(HttpStatus.CREATED)
            .body(AuthResponse(result.user.id, requireNotNull(result.user.email)))
    }

    /**
     * Verifies the password and starts a new session.
     *
     * 401 `INVALID_CREDENTIALS` for an unknown email or a wrong password, with the same response; an unknown
     * email still runs a password hash so timing does not reveal it. 400 `VALIDATION_ERROR` for a blank or
     * malformed email.
     */
    @PostMapping("/login")
    fun login(
        @Valid @RequestBody request: LoginRequest,
        httpRequest: HttpServletRequest,
        response: HttpServletResponse,
    ): AuthResponse {
        authRateLimiter.acquire(LOGIN, request.email, httpRequest.remoteAddr)
        val result = localCredentialService.login(request)
        authRateLimiter.refund(LOGIN, request.email)
        sessionCookieWriter.writeSessionCookie(response, result.session)
        return AuthResponse(result.user.id, requireNotNull(result.user.email))
    }

    private companion object {
        const val LOGIN = "login"
        const val REGISTER = "register"
    }
}
