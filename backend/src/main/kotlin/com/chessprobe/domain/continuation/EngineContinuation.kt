package com.chessprobe.domain.continuation

/** Outcome of one batch Stockfish search; only [COMPLETED] results carry principal variations. */
enum class SearchStatus {
    /** The engine reached `bestmove` within the watchdog timeout. */
    COMPLETED,

    /** The watchdog fired and `stop` drained the search; depth is kept but no PVs are returned. */
    INTERRUPTED,

    /** The engine could not be read or did not recover; depth is 0 and the PV list is empty. */
    FAILED,
}

/**
 * One MultiPV line from a Stockfish `info ... pv` update.
 *
 * @property rank 1-based MultiPV index; 1 is the engine's best line.
 * @property moves the line in UCI notation, starting with the move from the searched position.
 * @property achievedDepth search depth (plies) at which this line was reported.
 */
data class PrincipalVariation(
    val rank: Int,
    val moves: List<String>,
    val achievedDepth: Int,
)

/**
 * Result of a batch engine search for one position, consumed by dynamic similarity scoring.
 *
 * @property status how the search ended.
 * @property achievedDepth deepest depth reported by any PV; 0 when [status] is [SearchStatus.FAILED].
 * @property principalVariations PVs ordered by rank; empty unless [status] is [SearchStatus.COMPLETED].
 */
data class ContinuationResult(
    val status: SearchStatus,
    val achievedDepth: Int,
    val principalVariations: List<PrincipalVariation>,
)
