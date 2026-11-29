package com.chessprobe.dto

import com.chessprobe.service.EvidenceCombination
import com.chessprobe.service.ObjectiveEvidenceState
import com.fasterxml.jackson.annotation.JsonInclude
import java.util.UUID

/**
 * A training puzzle built from one of the user's weaknesses, as listed by `GET /api/puzzles`.
 *
 * [puzzleId] is the weakness position's id and [targetMove] the engine's best move (`null` when the analysis has
 * none). [mistakeRate] is the percentage of [timesReached] where the user made a mistake. [evalCp] is the position's
 * evaluation in centipawns; `null` when unknown or a mate score.
 */
@JsonInclude(JsonInclude.Include.ALWAYS)
data class PuzzleResponse(
    val puzzleId: UUID,
    val fen: String,
    val playerColor: String,
    val targetMove: String?,
    val acceptableMoves: List<AcceptableMove>,
    val movesPlayed: List<MoveBreakdown>,
    val priority: Double,
    val timesReached: Int,
    val mistakeCount: Int,
    val mistakeRate: Double,
    val evalCp: Int? = null,
    val gameUrls: List<String> = emptyList(),
    val recommendationPriority: Double,
    val objectiveEvidenceState: ObjectiveEvidenceState,
    val evidenceCombination: EvidenceCombination?,
    val practicalEvidence: PracticalEvidenceResponse,
)
