package com.chessprobe.dto

import java.time.Instant

/**
 * An imported game as listed by `GET /api/games`; [timeControl] is the platform's raw value and [result] the
 * account's own (`WIN`, `LOSS`, `DRAW`, or `null` when it cannot be determined).
 *
 * [movesAnalysed] of [movesTotal] plies are given while `IN_PROGRESS` or `PARTLY_ANALYZED`. [mistakeCount] and
 * [blunderCount] count only the account's moves, from the evaluations stored now, and are `null` unless `ANALYZED` or
 * `PARTLY_ANALYZED`. [moveCount] is the game's length in plies, `null` when the PGN cannot be read; [openingName] and
 * [eco] come from the PGN tags.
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
    val analysisStatus: GameAnalysisStatus = GameAnalysisStatus.NOT_ANALYZED,
    val movesAnalysed: Int? = null,
    val movesTotal: Int? = null,
    val mistakeCount: Int? = null,
    val blunderCount: Int? = null,
    val openingName: String? = null,
    val eco: String? = null,
    val moveCount: Int? = null,
)
