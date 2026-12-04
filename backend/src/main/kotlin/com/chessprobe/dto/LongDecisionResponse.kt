package com.chessprobe.dto

import com.chessprobe.domain.DecisionSeverity
import java.time.Instant
import java.util.UUID

/**
 * A move on which the user spent a long time, as listed by `GET /api/positions/long-decisions`.
 *
 * [decisionTimeMs] is the time spent on the move in milliseconds and [severity] its classification for
 * [timeControl]. [chessComUrl] links to the game on Chess.com; `null` when it cannot be built.
 */
data class LongDecisionOccurrenceResponse(
    val id: UUID,
    val positionId: UUID,
    val gameId: UUID,
    val fen: String,
    val playerColor: String,
    val plyNumber: Int,
    val movePlayed: String,
    val decisionTimeMs: Long,
    val timeControl: String,
    val platformGameId: String,
    val playedAt: Instant?,
    val opponentUsername: String?,
    val chessComUrl: String?,
    val severity: DecisionSeverity,
)

/** One page of [LongDecisionOccurrenceResponse]s; [page] is zero-based. */
data class LongDecisionPageResponse(
    val content: List<LongDecisionOccurrenceResponse>,
    val page: Int,
    val size: Int,
    val totalElements: Long,
    val totalPages: Int,
    val hasNext: Boolean,
)
