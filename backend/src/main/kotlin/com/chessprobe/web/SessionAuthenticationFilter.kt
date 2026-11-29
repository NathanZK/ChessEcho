package com.chessprobe.web

import com.chessprobe.config.SessionCookieProperties
import com.chessprobe.service.auth.IdentitySessionService
import com.chessprobe.service.auth.SessionSecrets
import jakarta.servlet.FilterChain
import jakarta.servlet.http.HttpServletRequest
import jakarta.servlet.http.HttpServletResponse
import org.springframework.http.HttpHeaders
import org.springframework.http.ResponseCookie
import org.springframework.web.filter.OncePerRequestFilter

/**
 * Resolves the opaque session cookie into a request-scoped [AuthenticatedPrincipal]
 * attribute and seeds the readable double-submit CSRF cookie when absent.
 *
 * The filter never rejects a request; it fails closed by simply not attaching a
 * principal, and authorization is enforced where a principal is required (via the
 * argument resolver).
 */
class SessionAuthenticationFilter(
    private val identitySessionService: IdentitySessionService,
    private val properties: SessionCookieProperties,
) : OncePerRequestFilter() {
    override fun doFilterInternal(
        request: HttpServletRequest,
        response: HttpServletResponse,
        filterChain: FilterChain,
    ) {
        val rawSecret = cookieValue(request, properties.cookie.name)
        if (rawSecret != null) {
            val principal = identitySessionService.resolveSession(rawSecret)
            if (principal != null) {
                request.setAttribute(PRINCIPAL_ATTRIBUTE, principal)
            }
        }
        ensureCsrfCookie(request, response)
        filterChain.doFilter(request, response)
    }

    private fun ensureCsrfCookie(
        request: HttpServletRequest,
        response: HttpServletResponse,
    ) {
        if (cookieValue(request, properties.csrf.cookieName) != null) {
            return
        }
        val token = SessionSecrets.generateSecret()
        val cookie =
            ResponseCookie
                .from(properties.csrf.cookieName, token)
                .httpOnly(false)
                .path(properties.cookie.path)
                .secure(properties.cookie.secure)
                .build()
        response.addHeader(HttpHeaders.SET_COOKIE, cookie.toString())
    }

    private fun cookieValue(
        request: HttpServletRequest,
        name: String,
    ): String? = request.cookies?.firstOrNull { it.name == name }?.value

    /** Request-attribute key also read by the principal argument resolver and `@RequestAttribute` parameters. */
    companion object {
        /** Request attribute holding the resolved [AuthenticatedPrincipal]; absent when there is no valid session. */
        const val PRINCIPAL_ATTRIBUTE = "com.chessprobe.web.AUTHENTICATED_PRINCIPAL"
    }
}
