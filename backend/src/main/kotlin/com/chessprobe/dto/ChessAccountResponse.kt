package com.chessprobe.dto

import java.util.UUID

/**
 * A chess account as returned by the `/api/accounts` endpoints; [platform] is a
 * [com.chessprobe.domain.Platform] name.
 */
data class ChessAccountResponse(
    val id: UUID,
    val platform: String,
    val username: String,
)
