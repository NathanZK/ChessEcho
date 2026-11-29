package com.chessprobe.config

import org.springframework.boot.context.properties.ConfigurationProperties
import java.time.Duration

/**
 * Configuration for the identity/session cookie, CSRF double-submit tokens,
 * session lifetimes, and the development-only principal gate (prefix
 * `chessprobe.auth`). All values have safe defaults so the foundation works
 * securely without external configuration; `cookie.secure` defaults to true
 * for production transport safety (#615).
 *
 * @property cookie Bound from `chessprobe.auth.cookie.*`; see [Cookie].
 * @property csrf Bound from `chessprobe.auth.csrf.*`; see [Csrf].
 * @property session Bound from `chessprobe.auth.session.*`; see [Session].
 * @property devMode Bound from `chessprobe.auth.dev-mode.*`; see [DevMode].
 * @property rateLimit Bound from `chessprobe.auth.rate-limit.*`; see [RateLimit].
 */
@ConfigurationProperties(prefix = "chessprobe.auth")
data class SessionCookieProperties(
    val cookie: Cookie = Cookie(),
    val csrf: Csrf = Csrf(),
    val session: Session = Session(),
    val devMode: DevMode = DevMode(),
    val rateLimit: RateLimit = RateLimit(),
) {
    /**
     * Attributes of the `HttpOnly` opaque session cookie. [path] and [secure] also apply to the CSRF
     * cookie.
     *
     * @property name Name the session cookie is set and read under; renaming it orphans existing browser
     *   sessions, so users must sign in again.
     * @property secure Sets the `Secure` attribute. Keep `true` outside plain-HTTP local development.
     * @property sameSite `SameSite` attribute value (`Lax`, `Strict` or `None`); applied to the session
     *   cookie only.
     * @property path Cookie `Path` for both the session and CSRF cookies.
     */
    data class Cookie(
        val name: String = "CHESSPROBE_SESSION",
        val secure: Boolean = true,
        val sameSite: String = "Lax",
        val path: String = "/",
    )

    /**
     * Double-submit CSRF token names. On the state-changing paths registered for CSRF enforcement, a
     * non-`GET`/`HEAD`/`OPTIONS` request whose header value does not equal the cookie value gets 403.
     *
     * @property cookieName Readable (non-`HttpOnly`) cookie seeded with a random token when absent.
     * @property headerName Request header that must echo the cookie value.
     */
    data class Csrf(
        val cookieName: String = "XSRF-TOKEN",
        val headerName: String = "X-XSRF-TOKEN",
    )

    /**
     * Session lifetimes.
     *
     * @property idleTimeout Inactivity limit; each authenticated request extends the session by this much,
     *   never past [absoluteTimeout].
     * @property absoluteTimeout Hard limit from session creation; also the session cookie's `Max-Age`.
     */
    data class Session(
        val idleTimeout: Duration = Duration.ofMinutes(30),
        val absoluteTimeout: Duration = Duration.ofDays(30),
    )

    /**
     * Development-only principal gate.
     *
     * @property enabled Registers the dev identity provider and dev session endpoint when a `dev` or
     *   `local` profile is active. `true` under any other profile aborts startup.
     */
    data class DevMode(
        val enabled: Boolean = false,
    )

    /**
     * Per-process login/registration throttling (#862), counted separately for register and login. Each
     * email and each client address gets a fixed window that starts at its first attempt; exceeding a limit
     * inside the window returns 429 `TOO_MANY_AUTH_ATTEMPTS`. Counts live in memory and reset on restart.
     *
     * @property maxAttemptsPerEmail Attempts allowed per canonical email per window; a successful login is
     *   refunded from this count.
     * @property maxAttemptsPerClient Attempts allowed per client socket address per window; never refunded.
     * @property window Length of each fixed window, measured from the key's first attempt.
     */
    data class RateLimit(
        val maxAttemptsPerEmail: Int = 5,
        val maxAttemptsPerClient: Int = 20,
        val window: Duration = Duration.ofMinutes(15),
    )
}
