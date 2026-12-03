package com.chessprobe.dto

import com.chessprobe.domain.DecisionSeverity
import com.chessprobe.domain.EvaluationLossSeverity
import com.fasterxml.jackson.annotation.JsonInclude
import java.time.Instant
import java.util.UUID

/** Where one game's analysis stands. */
enum class GameAnalysisStatus {
    /** Never requested, or requested and nothing evaluated. */
    NOT_ANALYZED,

    /** Queued behind another analysis of the account. */
    WAITING,

    /** Running now. */
    IN_PROGRESS,

    /** Stopped before every ply was evaluated. */
    PARTLY_ANALYZED,

    /** Every ply evaluated. */
    ANALYZED,
}

/**
 * One half-move of an analysed game, by either side, with engine and timing assessments.
 *
 * [bestEvalCp] is the evaluation after the engine's best move, in centipawns (`null` for a mate score), and [evalLoss]
 * the loss against it, in pawns. [decisionTimeMs] is the time spent on the move in milliseconds; it and
 * [decisionSeverity] are `null` for the opponent's plies and when the clock data is missing.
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
    val weaknessSeverity: EvaluationLossSeverity,
)

/**
 * Body of `POST /api/games/{id}/analyze` and `GET /api/games/{id}/analysis`.
 *
 * [result] is the account's own (`WIN`, `LOSS`, `DRAW`, or `null`). [plies] holds the evaluated half-moves of both
 * sides in move order, none when `NOT_ANALYZED`; [movesAnalysed] of [movesTotal] are plies of the whole game.
 * [accessToken] is set only on a guest's accepted start.
 */
data class GameAnalysisResponseDto(
    val gameId: UUID,
    val whiteUsername: String,
    val blackUsername: String,
    val timeControl: String?,
    val playedAt: Instant?,
    val result: String?,
    val analysisStatus: GameAnalysisStatus,
    val movesAnalysed: Int,
    val movesTotal: Int,
    val plies: List<AnalyzedPlyDto>,
    @field:JsonInclude(JsonInclude.Include.NON_NULL)
    val accessToken: String? = null,
)

/** Body of a guest's `POST /api/games/{id}/analyze`: the username (and optionally platform) the game was imported for. */
data class GameAnalysisStartRequest(
    val username: String? = null,
    val platform: com.chessprobe.domain.Platform? = null,
)
