package com.chessprobe.dto

import java.time.Instant

/**
 * An imported game as listed by the `/api/games` endpoints; [timeControl] and [result] are the platform's raw
 * values.
 */
data class GameDto(
    val id: String,
    val platformGameId: String,
    val timeControl: String?,
    val playedAt: Instant?,
    val result: String?,
    val whiteUsername: String?,
    val blackUsername: String?,
    val pgn: String,
)
