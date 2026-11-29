package com.chessprobe.dto

/**
 * An engine-evaluated move whose loss is within the caller's acceptance threshold, offered as an acceptable answer
 * for a puzzle or cluster position.
 * [evalLoss] is its loss against the engine's best move, in pawns, from the mover's perspective.
 */
data class AcceptableMove(
    val move: String,
    val evalLoss: Double,
)
