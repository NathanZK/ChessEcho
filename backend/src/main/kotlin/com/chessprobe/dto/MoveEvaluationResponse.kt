package com.chessprobe.dto

import com.fasterxml.jackson.annotation.JsonInclude

/**
 * Body of `GET /api/puzzles/evaluate-move`: how a move compares with Stockfish's best move in [fen].
 *
 * [bestEvalCp] is the best move's evaluation in centipawns, with a mate in N mapped to `±(10000 - 10 * N)`;
 * [evalCp] is the evaluated [move]'s score in the same units (`null` when the engine returned none). [evalLoss] is
 * the loss against [bestMove] in pawns, rounded to two decimals, and [acceptable] is `true` when it is at most
 * [maxEvalLoss], the largest loss still counted as acceptable; [threshold] carries the same value.
 */
@JsonInclude(JsonInclude.Include.ALWAYS)
data class MoveEvaluationResponse(
    val fen: String,
    val move: String,
    val bestMove: String,
    val bestEvalCp: Int?,
    val evalCp: Int?,
    val evalLoss: Double,
    val maxEvalLoss: Double,
    val threshold: Double,
    val acceptable: Boolean,
)
