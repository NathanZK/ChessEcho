package com.chessprobe.dto

import com.chessprobe.domain.DecisionSeverity
import com.chessprobe.domain.PositionWeaknessSeverity
import java.time.Instant
import java.util.UUID

/**
 * Outcome of a game analysis request: `COMPLETE`, or `CAPACITY_EXCEEDED` when the engine had no free capacity to
 * analyse missing positions, which the endpoint returns as 429 with `Retry-After`.
 */
enum class GameAnalysisStatus {
    COMPLETE,
    CAPACITY_EXCEEDED,
}

/**
 * One of the user's moves in an analysed game, with engine and timing assessments.
 *
 * Engine fields are `null` when the position has no stored analysis or the played move was not evaluated.
 * [bestEvalCp] is the evaluation after the engine's best move, in centipawns (`null` for a mate score), and
 * [evalLoss] the loss against it, in pawns. [decisionTimeMs] is the time spent on the move in milliseconds;
 * it and [decisionSeverity] are `null` when the clock data is missing.
 */
data class AnalyzedPlyDto(
    val plyNumber: Int,
    val movePlayed: String,
    val playerColor: String,
    val preMoveFen: String,
    val decisionTimeMs: Long?,
    val decisionSeverity: DecisionSeverity?,
    val bestMove: String?,
    val bestEvalCp: Int?,
    val evalCp: Int?,
    val evalLoss: Double?,
    val weaknessSeverity: PositionWeaknessSeverity?,
)

/**
 * Body of `POST /api/games/{id}/analyze`: per-ply analysis of the user's moves in one game.
 *
 * With [analysisStatus] `CAPACITY_EXCEEDED`, [plies] only carry analysis that already existed.
 */
data class GameAnalysisResponseDto(
    val gameId: UUID,
    val whiteUsername: String,
    val blackUsername: String,
    val timeControl: String?,
    val playedAt: Instant?,
    val result: String?,
    val analysisStatus: GameAnalysisStatus,
    val plies: List<AnalyzedPlyDto>,
)
