package com.chessprobe.domain.continuation

/**
 * Why replay of a forcing Stockfish PV stopped (see `StockfishService.resolveForcingPvContinuation`).
 *
 * [QUIET_STOP] and [TERMINAL] count as resolved; every other reason marks the continuation unresolved.
 */
enum class TerminationReason {
    /** The next PV move is not forcing, or the engine returned no PV within its limits. */
    QUIET_STOP,

    /** The replay reached checkmate, stalemate or a draw (or the root position already was one). */
    TERMINAL,

    /** The PV ran out of moves, or its next move was illegal, while the line was still forcing. */
    PV_EXHAUSTED,

    /** The replay hit `QuiescenceOptions.maxPlies` before the line went quiet. */
    PLY_LIMIT,

    /** The search hit its node budget without producing a PV. */
    NODE_LIMIT,

    /** The engine did not answer within `QuiescenceOptions.timeoutMs`. */
    TIMEOUT,

    /** The engine process failed to start or the search threw. */
    ENGINE_ERROR,
}
