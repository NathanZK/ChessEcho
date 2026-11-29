package com.chessprobe.service.auth

import java.time.Instant
import java.util.UUID

/**
 * The request-scoped authenticated principal. It deliberately carries no raw
 * session secret and no session id — only the internal owner key and whether the
 * session was established through the development principal path.
 *
 * @property appUserId Owner key used to scope all per-user data.
 * @property devPrincipal `true` when the session came from the development-only sign-in.
 */
data class AuthenticatedPrincipal(
    val appUserId: UUID,
    val devPrincipal: Boolean,
)

/**
 * The result of establishing (or rotating) a session. The [rawSecret] is returned
 * exclusively so the cookie writer can emit it; it is never persisted or logged.
 *
 * @property rawSecret Opaque session secret for the cookie; only its SHA-256 hash is stored.
 * @property idleExpiresAt When the session lapses without further use; slides forward on each request.
 * @property absoluteExpiresAt Hard expiry; never extended.
 * @property principal The principal the session resolves to.
 */
data class EstablishedSession(
    val rawSecret: String,
    val idleExpiresAt: Instant,
    val absoluteExpiresAt: Instant,
    val principal: AuthenticatedPrincipal,
)
