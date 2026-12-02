package com.chessprobe.dto

import com.chessprobe.domain.DecisionSeverity
import com.chessprobe.domain.EvaluationLossSeverity
import com.chessprobe.domain.clustering.ClusterType
import com.fasterxml.jackson.annotation.JsonInclude
import java.time.Instant
import java.time.LocalDate
import java.time.YearMonth
import java.time.ZoneOffset
import java.util.UUID

/**
 * Body of `POST /api/weaknesses/recurring/discover`: selects the account and filters for a discovery job.
 *
 * [timeControls] are time-control names, matched case-insensitively against [ALLOWED_TIME_CONTROLS].
 * [minEvalLoss] (non-negative) keeps only clusters with an occurrence losing at least this many pawns. [fromDate]
 * and the inclusive [toDate] bound the games, each as `YYYY-MM`, `YYYY-MM-DD` or an ISO instant, in UTC.
 */
data class RecurringDiscoveryRequest(
    val accountId: UUID? = null,
    val username: String? = null,
    val clusterType: ClusterType? = null,
    val timeControls: List<String> = listOf("RAPID", "BLITZ", "BULLET"),
    val minMistakeSeverity: EvaluationLossSeverity? = null,
    val minEvalLoss: Double? = null,
    val fromDate: String? = null,
    val toDate: String? = null,
) {
    /**
     * Throws [IllegalArgumentException] for a negative [minEvalLoss], an unknown time control, or a [fromDate] after
     * [toDate]; dates that cannot be parsed are not rejected here.
     */
    fun validate() {
        if (minEvalLoss != null) {
            require(minEvalLoss >= 0.0) { "minEvalLoss must be non-negative: $minEvalLoss" }
        }
        val invalidControls = timeControls.filter { it.uppercase() !in ALLOWED_TIME_CONTROLS }
        require(invalidControls.isEmpty()) {
            "Invalid time controls: $invalidControls. Allowed: $ALLOWED_TIME_CONTROLS"
        }
        if (!fromDate.isNullOrBlank() && !toDate.isNullOrBlank()) {
            val from = parseDateBoundary(fromDate, isEnd = false)
            val to = parseDateBoundary(toDate, isEnd = true)
            if (from != null && to != null) {
                require(!from.isAfter(to)) { "fromDate must not be after toDate: $fromDate > $toDate" }
            }
        }
    }

    /** Validation inputs for [validate]: the accepted time-control names and the date-boundary parser. */
    companion object {
        val ALLOWED_TIME_CONTROLS = setOf("RAPID", "BLITZ", "BULLET", "CLASSICAL")

        /**
         * Parses [dateStr] as `YYYY-MM`, `YYYY-MM-DD` or an ISO instant, in UTC.
         *
         * With [isEnd], a month or day resolves to its last second (23:59:59); otherwise to its first instant. Returns
         * `null` when the value cannot be parsed.
         */
        fun parseDateBoundary(
            dateStr: String,
            isEnd: Boolean,
        ): Instant? =
            runCatching {
                val trimmed = dateStr.trim()
                when {
                    trimmed.length == 7 -> {
                        val ym = YearMonth.parse(trimmed)
                        if (isEnd) {
                            ym
                                .atEndOfMonth()
                                .atTime(23, 59, 59)
                                .atZone(ZoneOffset.UTC)
                                .toInstant()
                        } else {
                            ym
                                .atDay(1)
                                .atStartOfDay()
                                .toInstant(ZoneOffset.UTC)
                        }
                    }
                    trimmed.length == 10 -> {
                        val ld = LocalDate.parse(trimmed)
                        if (isEnd) {
                            ld
                                .atTime(23, 59, 59)
                                .atZone(ZoneOffset.UTC)
                                .toInstant()
                        } else {
                            ld
                                .atStartOfDay()
                                .toInstant(ZoneOffset.UTC)
                        }
                    }
                    else -> Instant.parse(trimmed)
                }
            }.getOrNull()
    }
}

/**
 * State of a recurring-weakness discovery job, returned when it starts, when polled and when cancelled.
 *
 * [status] is a [com.chessprobe.domain.DiscoveryJobStatus] name and [stage] a [com.chessprobe.domain.DiscoveryStage]
 * name; [progressPercent] runs from 0 to 100. [warningMessage] is set when the job completed on partial data.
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
 * The map-valued fields are keyed by enum name: [evalLossDistribution] and [evalLossPercentages] by
 * [EvaluationLossSeverity].
 */
data class RecurringWeaknessResponse(
    val clusterId: UUID,
    val clusterType: ClusterType,
    val recommendationPriority: Double,
    val representativeFen: String,
    val memberPositionCount: Int,
    val totalOccurrences: Int,
    val distinctGamesCount: Int,
    val mistakeCount: Int,
    val mistakeFrequency: Double,
    val blunderRate: Double,
    val evaluatedOccurrences: Int,
    val unevaluatedOccurrences: Int,
    val evalLossDistribution: Map<String, Int>,
    val evalLossPercentages: Map<String, Double>,
    val timingProfile: Map<String, Int>,
    val formatBreakdown: Map<String, Int>,
)

/**
 * One occurrence of a cluster member position in the user's games.
 *
 * [evalLoss] is the loss against the engine's best move, in pawns (`null` when not evaluated). [decisionTimeMs] is
 * the time spent on the move in milliseconds (`null` when the clock data is missing). [moveNumber] is the full-move
 * number derived from [plyNumber].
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
)

/**
 * One page of a cluster's member positions, from `GET /api/weaknesses/recurring/{clusterId}/positions`; [page] is
 * zero-based.
 */
data class ClusterMemberPositionsResponse(
    val page: Int,
    val size: Int,
    val totalElements: Long,
    val totalPages: Int,
    val hasNext: Boolean,
    val positions: List<ClusterMemberPositionDto>,
)
