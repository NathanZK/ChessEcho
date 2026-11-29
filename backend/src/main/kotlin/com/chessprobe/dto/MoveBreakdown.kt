package com.chessprobe.dto

/**
 * A move the user played from a weakness position, aggregated across games: [move] was played
 * [timesPlayed] times, losing [averageLoss] pawns (not centipawns) on average against the engine's best
 * move. [practicalEvidence] is the game-result evidence for the move, `null` when it was not computed.
 */
data class MoveBreakdown(
    val move: String,
    val timesPlayed: Int,
    val averageLoss: Double,
    val practicalEvidence: PracticalEvidenceResponse? = null,
)
