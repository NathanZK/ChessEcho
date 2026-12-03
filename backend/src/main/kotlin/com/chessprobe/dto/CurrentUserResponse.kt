package com.chessprobe.dto

import java.util.UUID

/**
 * The current-session summary returned by `GET /api/me`. It deliberately exposes
 * no reusable credential — no raw secret, no token hash, and no session id.
 * [email] is the signed-in user's canonical email, or null for a development principal.
 */
data class CurrentUserResponse(
    val userId: UUID,
    val devPrincipal: Boolean,
    val email: String? = null,
)
