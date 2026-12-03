package com.chessprobe.dto

import com.chessprobe.domain.EvaluationLossSeverity
import com.chessprobe.domain.clustering.ClusterType
import java.time.Instant
import java.util.UUID

/**
 * Direction of a practised weakness's headline rate. `INSUFFICIENT_DATA` when there is no change figure or fewer than
 * 5 games on either side; `STEADY` within 10 percent relative change, `IMPROVING` below -10, `WORSE` above +10.
 */
enum class ProgressTrend {
    IMPROVING,
    STEADY,
    WORSE,
    INSUFFICIENT_DATA,
}

/**
 * A practised exact position. [rateBefore] and [rateNow] are percentages (0-100) of occurrences losing at least the
 * [headlineBand]'s lower bound, unevaluated ones counted as not a mistake; [change] is relative percent. A rate is null
 * without a baseline or a measured interval. Games are distinct dated games.
 */
data class PracticedPositionProgress(
    val positionId: UUID,
    val playerColor: String,
    val fen: String,
    val headlineBand: EvaluationLossSeverity,
    val rateBefore: Double?,
    val rateNow: Double?,
    val change: Double?,
    val trend: ProgressTrend,
    val gamesBefore: Int,
    val gamesAfter: Int,
    val undatedExcluded: Int,
)

/** One zero-based page of `GET /api/progress/positions`. */
data class PracticedPositionsResponse(
    val page: Int,
    val size: Int,
    val totalElements: Long,
    val totalPages: Int,
    val hasNext: Boolean,
    val positions: List<PracticedPositionProgress>,
)

/**
 * A practised cluster weakness. Rates are percentages (0-100) of *evaluated* occurrences in [headlineBand] or worse,
 * so they are not comparable with [PracticedPositionProgress]. [headlineBand] and the rates are null when nothing is
 * evaluated. [change] is relative percent. Occurrence counts cover dated games only.
 */
data class ClusterProgressRow(
    val clusterId: UUID,
    val clusterType: ClusterType,
    val rank: Int,
    val headlineBand: EvaluationLossSeverity?,
    val rateBefore: Double?,
    val rateNow: Double?,
    val change: Double?,
    val trend: ProgressTrend,
    val gamesBefore: Int,
    val gamesAfter: Int,
    val evaluatedOccurrences: Int,
    val unevaluatedOccurrences: Int,
    val undatedExcluded: Int,
)

/**
 * One period of a cluster's progress. The four rates are exclusive percentages of evaluated occurrences, null when
 * none is evaluated; [games] counts distinct games with an evaluated occurrence. [startedAt] is the earliest play date
 * for the baseline and the solve time for an interval.
 */
data class ClusterProgressPoint(
    val startedAt: Instant,
    val inaccuracyRate: Double?,
    val mistakeRate: Double?,
    val blunderRate: Double?,
    val playedWellRate: Double?,
    val evaluatedOccurrences: Int,
    val games: Int,
)

/** Body of `GET /api/progress/weaknesses/{clusterId}`; [baseline] is null with no dated occurrence before practice. */
data class ClusterProgressResponse(
    val clusterId: UUID,
    val baseline: ClusterProgressPoint?,
    val points: List<ClusterProgressPoint>,
    val currentIntervalState: ProgressIntervalState,
    val undatedExcluded: Int,
)
