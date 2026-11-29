package com.chessprobe.service.continuation

import com.chessprobe.domain.continuation.TerminationReason

data class ContinuationCandidate(
    val move: String,
    val resultingFen: String,
    val providerType: String,
    val evalCp: Int? = null,
    val evalLoss: Double? = null,
    val timesPlayed: Int? = null,
    val continuationMoves: List<String> = emptyList(),
    val continuationSanMoves: List<String> = emptyList(),
    val terminalFen: String = resultingFen,
    val pliesResolved: Int = 0,
    val isTerminal: Boolean = false,
    val terminationReason: TerminationReason? = null,
)

interface MoveProvider {
    val providerType: String

    /**
     * Obtains continuation candidate moves for a given position in FEN format.
     *
     * @param fen The chess position in FEN notation.
     * @param ratingBand The desired rating band of the opponent, if applicable.
     * @return List of [ContinuationCandidate] containing candidate moves, resulting FENs, and provider metadata.
     */
    fun getContinuationCandidates(
        fen: String,
        ratingBand: String? = null,
    ): List<ContinuationCandidate>
}
