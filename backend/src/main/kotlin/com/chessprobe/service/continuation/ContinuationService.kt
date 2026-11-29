package com.chessprobe.service.continuation

import com.chessprobe.domain.ContinuationMode
import org.slf4j.LoggerFactory
import org.springframework.beans.factory.annotation.Qualifier
import org.springframework.stereotype.Service

data class ContinuationResult(
    val fen: String,
    val requestedMode: ContinuationMode,
    val effectiveProvider: String,
    val candidates: List<ContinuationCandidate>,
)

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
