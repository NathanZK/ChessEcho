package com.chessprobe.service.continuation

import com.chessprobe.domain.continuation.TerminationReason

/**
 * One candidate move from a position plus the forcing continuation that follows it.
 *
 * @property move the candidate move in SAN.
 * @property resultingFen position after [move].
 * @property providerType [MoveProvider.providerType] of the provider that produced this candidate.
 * @property evalCp engine score in centipawns from the side to move in the source position; null for mate scores.
 * @property evalLoss loss against the best candidate in pawns (>= 0); null when either score is a mate score.
 * @property continuationMoves forcing continuation from [resultingFen] in UCI; empty if none was resolved.
 * @property continuationSanMoves [continuationMoves] in SAN.
 * @property terminalFen position where the continuation stopped; [resultingFen] when there is none.
 * @property pliesResolved number of continuation plies replayed.
 * @property isTerminal true when the continuation ended in checkmate, stalemate or a draw.
 * @property terminationReason why the continuation stopped; null when no continuation could be computed.
 */
data class ContinuationCandidate(
    val move: String,
    val resultingFen: String,
    val providerType: String,
    val evalCp: Int? = null,
    val evalLoss: Double? = null,
    val continuationMoves: List<String> = emptyList(),
    val continuationSanMoves: List<String> = emptyList(),
    val terminalFen: String = resultingFen,
    val pliesResolved: Int = 0,
    val isTerminal: Boolean = false,
    val terminationReason: TerminationReason? = null,
)

/** Source of continuation candidates for a position; implementations may block on engine work. */
interface MoveProvider {
    /** Stable label recorded on each [ContinuationCandidate], for example `ENGINE`. */
    val providerType: String

    /**
     * Obtains continuation candidate moves for a given position in FEN format.
     *
     * @param fen The chess position in FEN notation.
     * @return List of [ContinuationCandidate] containing candidate moves, resulting FENs, and provider metadata.
     */
    fun getContinuationCandidates(fen: String): List<ContinuationCandidate>
}
