package com.chessprobe.dto

import com.chessprobe.domain.ContinuationMode
import com.chessprobe.service.continuation.ContinuationCandidate
import com.fasterxml.jackson.annotation.JsonInclude

/**
 * Body of `GET /api/puzzles/continuation`: candidate continuation moves for [fen].
 *
 * [effectiveProvider] names the move provider that actually answered [requestedMode]. The endpoint returns 404
 * instead of this body when there are no candidates.
 */
@JsonInclude(JsonInclude.Include.ALWAYS)
data class ContinuationResponse(
    val fen: String,
    val requestedMode: ContinuationMode,
    val effectiveProvider: String,
    val candidates: List<ContinuationCandidate>,
)
