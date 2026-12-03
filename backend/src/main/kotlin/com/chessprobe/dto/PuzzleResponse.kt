package com.chessprobe.dto

import com.chessprobe.domain.EvaluationLossSeverity
import com.chessprobe.domain.clustering.ClusterType
import com.fasterxml.jackson.annotation.JsonInclude
import java.util.UUID

/** Why a position hurt: a loss of 1.50 pawns or more, or a significant or critical think for its speed. */
enum class PuzzleTag {
    LOSS,
    DECISION_TIME,
}

/**
 * The cluster a puzzle is served under. A queue slot is ([clusterId], puzzle id): a position in two clusters appears
 * once under each.
 *
 * [rank] is the cluster's place among its [clusterType] in the unfiltered recurring-weakness list (1 = most costly)
 * and [criticality] the band of its mean mistake loss (`null` without a mistake). [puzzleCount] and the 1-based
 * [indexInWeakness] count the weakness's puzzles after filters.
 */
data class PuzzleWeakness(
    val clusterId: UUID,
    val clusterType: ClusterType,
    val rank: Int,
    val criticality: EvaluationLossSeverity?,
    val puzzleCount: Int,
    val indexInWeakness: Int,
)

/**
 * A training puzzle built from a member position of one of the user's clusters, as listed by `GET /api/puzzles`.
 *
 * [puzzleId] is the position's id and [targetMove] the engine's best move. The statistics cover every one of the
 * user's occurrences at the position: a mistake is a loss of 0.30 pawns or more, [mistakeRate] is the percentage of
 * [timesReached] that were mistakes and [priority] their mean loss. [acceptableMoves] lose at most 0.80 pawns and
 * were never one of the user's mistakes here. [evalCp] is the position's evaluation in centipawns; `null` when
 * unknown or a mate score.
 */
@JsonInclude(JsonInclude.Include.ALWAYS)
data class PuzzleResponse(
    val puzzleId: UUID,
    val fen: String,
    val playerColor: String,
    val targetMove: String,
    val acceptableMoves: List<AcceptableMove>,
    val movesPlayed: List<MoveBreakdown>,
    val priority: Double,
    val timesReached: Int,
    val mistakeCount: Int,
    val mistakeRate: Double,
    val evalCp: Int? = null,
    val gameUrls: List<String> = emptyList(),
    val weakness: PuzzleWeakness,
    val tags: List<PuzzleTag>,
)
