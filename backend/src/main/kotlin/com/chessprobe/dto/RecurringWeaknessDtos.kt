package com.chessprobe.dto

import com.chessprobe.domain.DecisionSeverity
import com.chessprobe.domain.EvaluationLossSeverity
import com.chessprobe.domain.TimeControl
import com.chessprobe.domain.clustering.ClusterType
import com.fasterxml.jackson.annotation.JsonInclude
import java.time.Instant
import java.util.UUID

/**
 * Body of `POST /api/weaknesses/recurring/discover`: selects the account and what to build.
 *
 * Without [clusterType] both types are built. Without [rebuild] a type that already has an active snapshot is reused;
 * with it the targeted types are generated again and replace the old clusters only once the job completes.
 */
data class RecurringDiscoveryRequest(
    val accountId: UUID? = null,
    val username: String? = null,
    val clusterType: ClusterType? = null,
    val rebuild: Boolean = false,
)

/**
 * State of a recurring-weakness discovery job, returned when it starts, when polled and when cancelled.
 *
 * [status] is a [com.chessprobe.domain.DiscoveryJobStatus] name and [stage] a [com.chessprobe.domain.DiscoveryStage]
 * name; [progressPercent] runs from 0 to 100. [warningMessage] is set when the job completed on partial data.
 * [failedClusterTypes] lists the types whose clusters this job could not replace; they keep their previous ones.
 */
data class RecurringDiscoveryJobResponse(
    val jobId: UUID,
    val accountId: UUID,
    val status: String,
    val progressPercent: Int,
    val stage: String,
    val errorMessage: String? = null,
    val warningMessage: String? = null,
    val createdAt: Instant,
    val updatedAt: Instant,
    val failedClusterTypes: List<ClusterType> = emptyList(),
    /**
     * Returned only in the response that starts a guest job. The guest sends it back in the
     * `X-Discovery-Job-Token` header to poll or cancel that job.
     */
    @JsonInclude(JsonInclude.Include.NON_NULL)
    val guestAccessToken: String? = null,
) {
    override fun toString(): String =
        "RecurringDiscoveryJobResponse(jobId=$jobId, accountId=$accountId, status=$status, stage=$stage, " +
            "progressPercent=$progressPercent, guestAccessToken=${if (guestAccessToken == null) "null" else "[REDACTED]"})"
}

/**
 * A recurring weakness (a cluster of similar positions where the user errs), as listed by
 * `GET /api/weaknesses/recurring`.
 *
 * An error is an evaluated occurrence losing 0.30 pawns or more; [mistakeCount] counts them. The map-valued fields
 * are keyed by [EvaluationLossSeverity] name: [evalLossDistribution] holds occurrence counts, `UNEVALUATED` included,
 * and [evalLossPercentages] the four evaluated bands as percentages (0-100, unrounded) of [evaluatedOccurrences].
 * [meanMistakeLoss] is the mean loss of the errors, in pawns, and [criticality] its band; both are null without an
 * error. [rates] and [evalLossPercentages] are null when nothing is evaluated. [playablePositionCount] counts member
 * positions with an engine best move.
 */
data class RecurringWeaknessResponse(
    val clusterId: UUID,
    val clusterType: ClusterType,
    val representativeFen: String,
    val memberPositionCount: Int,
    val totalOccurrences: Int,
    val distinctGamesCount: Int,
    val mistakeCount: Int,
    val rates: ErrorRates?,
    val evaluatedOccurrences: Int,
    val unevaluatedOccurrences: Int,
    val evalLossDistribution: Map<String, Int>,
    val evalLossPercentages: Map<String, Double>?,
    val meanMistakeLoss: Double?,
    val criticality: EvaluationLossSeverity?,
    val timeControlDecisionStats: List<TimeControlDecisionStats>,
    val playablePositionCount: Int,
    val results: ClusterResults,
    val formatBreakdown: Map<String, Int>,
)

/**
 * Share of evaluated occurrences in each error band, as percentages from 0 to 100, unrounded: [inaccuracy] loses 0.30
 * to under 0.80 pawns, [mistake] 0.80 to under 1.50 and [blunder] 1.50 or more.
 */
data class ErrorRates(
    val inaccuracy: Double,
    val mistake: Double,
    val blunder: Double,
)

/**
 * Think time in one time control. [occurrences] counts those with a clock reading, [averageDecisionTimeMs] is their
 * mean in milliseconds and [decisionSeverity] classifies that mean.
 */
data class TimeControlDecisionStats(
    val timeControl: TimeControl,
    val occurrences: Int,
    val averageDecisionTimeMs: Long,
    val decisionSeverity: DecisionSeverity,
)

/**
 * Results, from the account's side, of the games where any member position occurred, each game counted once; games
 * without a usable result are left out. [scoreRate] is wins plus half the draws as a percentage (0-100), or null when
 * no game has a result.
 */
data class ClusterResults(
    val wins: Int,
    val draws: Int,
    val losses: Int,
    val scoreRate: Double?,
)

/**
 * Whether one cluster type has an active snapshot ([built], even with no cluster of the minimum size) and when it
 * completed.
 */
data class ClusterTypeFreshness(
    val built: Boolean,
    val completedAt: Instant?,
)

/**
 * How current an account's clusters are. [built] is true only when every type is built; [completedAt] is then the
 * older completion time and [newAnalyzedGames] the analysed games not included in that older snapshot. Both are null
 * otherwise.
 */
data class ClusterFreshnessResponse(
    val types: Map<ClusterType, ClusterTypeFreshness>,
    val built: Boolean,
    val completedAt: Instant?,
    val newAnalyzedGames: Int?,
)

/**
 * One member position of a cluster, with every time the user played it.
 *
 * [occurrences] is newest first, undated last, and holds [occurrenceCount] entries. [headlineBand] is the most severe
 * band among the evaluated ones (null when none is evaluated). [movePlayed], [evalLoss], [mistakeSeverity],
 * [decisionTimeMs], [gameId] and the other per-game fields describe the newest occurrence. Losses are in pawns,
 * [decisionTimeMs] in milliseconds, and [moveNumber] is the full-move number derived from [plyNumber].
 */
data class ClusterMemberPositionDto(
    val positionId: UUID,
    val fen: String,
    val playerColor: String,
    val movePlayed: String,
    val targetMove: String? = null,
    val acceptableMoves: List<AcceptableMove>? = null,
    val evalLoss: Double? = null,
    val mistakeSeverity: EvaluationLossSeverity = EvaluationLossSeverity.UNEVALUATED,
    val decisionTimeMs: Long? = null,
    val decisionSeverity: DecisionSeverity = DecisionSeverity.UNKNOWN,
    val timeControl: String? = null,
    val gameId: UUID,
    val platformGameId: String,
    val plyNumber: Int,
    val moveNumber: Int = (plyNumber + 1) / 2,
    val occurrenceCount: Int = 1,
    val lastPlayedAt: Instant? = null,
    val headlineBand: EvaluationLossSeverity? = null,
    val occurrences: List<ClusterOccurrenceDto> = emptyList(),
)

/**
 * One time a member position was played. [playedAt] is null when the game has no date, [evalLoss] (pawns) null when
 * the move is not evaluated, in which case [severity] is `UNEVALUATED`. [gameAnalysed] is true when the game's analysis
 * status is `ANALYZED` now (the same rule as a position occurrence's `gameAnalysed`).
 */
data class ClusterOccurrenceDto(
    val gameId: UUID,
    val platformGameId: String,
    val plyNumber: Int,
    val playedAt: Instant?,
    val movePlayed: String,
    val evalLoss: Double?,
    val severity: EvaluationLossSeverity,
    val gameAnalysed: Boolean = false,
)

/**
 * One page of a cluster's member positions, from `GET /api/weaknesses/recurring/{clusterId}/positions`; [page] is
 * zero-based and [totalElements] counts positions.
 */
data class ClusterMemberPositionsResponse(
    val page: Int,
    val size: Int,
    val totalElements: Long,
    val totalPages: Int,
    val hasNext: Boolean,
    val positions: List<ClusterMemberPositionDto>,
)
