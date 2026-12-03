package com.chessprobe.dto

import com.chessprobe.domain.EvaluationLossSeverity
import com.chessprobe.domain.GamePhase
import com.fasterxml.jackson.annotation.JsonInclude
import java.time.Instant
import java.util.UUID

/**
 * One time the user reached a position.
 *
 * [evalLoss] is the loss against the engine's best move in pawns; it is `null`, and [severity] `UNEVALUATED`, when
 * the move has no evaluation. [timeControl] is the game's stored value. [playedAt] is `null` for an undated game.
 * [gameAnalysed] is true when every stored move of the game has an engine evaluation.
 */
@JsonInclude(JsonInclude.Include.ALWAYS)
data class PositionOccurrenceDto(
    val gameId: UUID,
    val platformGameId: String,
    val plyNumber: Int,
    val playedAt: Instant?,
    val movePlayed: String,
    val evalLoss: Double?,
    val severity: EvaluationLossSeverity,
    val phase: GamePhase,
    val timeControl: String?,
    val gameAnalysed: Boolean,
)

/** One page of `GET /api/positions/{positionId}/occurrences`, newest first; [page] is zero-based. */
data class PositionOccurrencesResponse(
    val page: Int,
    val size: Int,
    val totalElements: Long,
    val totalPages: Int,
    val hasNext: Boolean,
    val occurrences: List<PositionOccurrenceDto>,
)
