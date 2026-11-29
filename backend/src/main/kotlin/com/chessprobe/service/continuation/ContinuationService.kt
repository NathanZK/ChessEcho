package com.chessprobe.service.continuation

import com.chessprobe.domain.ContinuationMode
import org.slf4j.LoggerFactory
import org.springframework.beans.factory.annotation.Qualifier
import org.springframework.stereotype.Service

/**
 * Engine continuation candidates for one position, as returned by [ContinuationService.getContinuation].
 *
 * @property fen the position the candidates were generated from, echoed unchanged.
 * @property requestedMode the mode the caller asked for; currently always served by the engine.
 * @property effectiveProvider [MoveProvider.providerType] of the provider that produced [candidates].
 * @property candidates candidate moves in MultiPV rank order; empty when neither the MultiPV search nor the
 * fallback yields a move.
 */
data class ContinuationResult(
    val fen: String,
    val requestedMode: ContinuationMode,
    val effectiveProvider: String,
    val candidates: List<ContinuationCandidate>,
)

/** Serves continuation candidates for a position by delegating to the engine [MoveProvider]. */
@Service
class ContinuationService(
    @Qualifier("engineMoveProvider")
    private val engineMoveProvider: MoveProvider,
) {
    private val log = LoggerFactory.getLogger(javaClass)

    /**
     * Returns engine continuation candidates for the position.
     *
     * @param fen The baseline position in FEN notation.
     * @param mode The requested continuation mode. ENGINE is the only mode.
     * @return [ContinuationResult] containing starting FEN, requestedMode, effectiveProvider, and the [ContinuationCandidate]s.
     */
    fun getContinuation(
        fen: String,
        mode: ContinuationMode = ContinuationMode.ENGINE,
    ): ContinuationResult {
        log.debug("Continuation request received for FEN: {} with mode: {}", fen, mode)
        return ContinuationResult(
            fen = fen,
            requestedMode = mode,
            effectiveProvider = engineMoveProvider.providerType,
            candidates = engineMoveProvider.getContinuationCandidates(fen),
        )
    }
}
