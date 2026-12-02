package com.chessprobe.service.clustering

import com.chessprobe.domain.CommunityPatternClassification
import com.chessprobe.domain.DecisionSeverity
import com.chessprobe.domain.EvaluationLossSeverity
import com.chessprobe.domain.PositionOccurrence
import com.chessprobe.domain.TimeControl
import com.chessprobe.domain.clustering.PositionCluster
import com.chessprobe.service.DecisionTimingPolicy
import com.chessprobe.service.EvaluationLossPolicy
import org.springframework.beans.factory.annotation.Value
import org.springframework.stereotype.Service
import java.util.UUID
import kotlin.math.round

/** Mistake, timing and format statistics over all occurrences of a cluster's member positions. */
data class CommunityWeaknessProfile(
    /** Profiled [PositionCluster]. */
    val clusterId: UUID,
    /** Number of distinct positions in the cluster. */
    val memberPositionCount: Int,
    /** Occurrences of member positions across the user's games. */
    val totalOccurrences: Int,
    /** Distinct games the occurrences come from. */
    val distinctGamesCount: Int,
    /** RECURRING_WEAKNESS when the occurrences span at least two games, otherwise SINGLE_GAME_PATTERN. */
    val classification: CommunityPatternClassification,
    /** Evaluated occurrences whose severity is worse than NO_CONCERN. */
    val mistakeCount: Int,
    /** [mistakeCount] as a percentage (0-100, two decimals) of [evaluatedOccurrences]; 0.0 if none evaluated. */
    val mistakeFrequency: Double,
    /** BLUNDER occurrences as a percentage (0-100, two decimals) of [evaluatedOccurrences]; 0.0 if none evaluated. */
    val blunderRate: Double,
    /** Occurrences with a usable eval loss (not UNEVALUATED). */
    val evaluatedOccurrences: Int = totalOccurrences,
    /** Occurrences whose eval loss is missing, negative or non-finite. */
    val unevaluatedOccurrences: Int = 0,
    /** Occurrence count per severity, with every [EvaluationLossSeverity] present (including UNEVALUATED). */
    val evalLossDistribution: Map<EvaluationLossSeverity, Int> = emptyMap(),
    /** [evalLossDistribution] as percentages (0-100, two decimals) of [totalOccurrences]. */
    val evalLossPercentages: Map<EvaluationLossSeverity, Double> = emptyMap(),
    /** Occurrence count per decision-time severity; UNKNOWN when the move time is missing. */
    val timingProfile: Map<DecisionSeverity, Int> = emptyMap(),
    /** Occurrence count per time-control name, `UNKNOWN` when the game's time control is unrecognised. */
    val formatBreakdown: Map<String, Int> = emptyMap(),
)

/**
 * Turns a cluster's member occurrences into a [CommunityWeaknessProfile]. Pure computation; no persistence.
 *
 * Clusters smaller than `chessprobe.weakness.community.min-size` (default 10) are not profiled.
 */
@Service
class CommunityWeaknessService(
    private val decisionTimingPolicy: DecisionTimingPolicy,
    @Value("\${chessprobe.weakness.community.min-size:10}")
    private val minCommunitySize: Int = 10,
) {
    /**
     * Profiles [cluster] from [memberOccurrences], classifying each occurrence's eval loss (pawns, keyed by
     * occurrence id in [occurrenceEvaluations]; missing or null means unevaluated) with `EvaluationLossPolicy`.
     *
     * Returns null when the cluster is below the minimum size or has no occurrences.
     */
    fun profileCommunity(
        cluster: PositionCluster,
        memberOccurrences: List<PositionOccurrence>,
        occurrenceEvaluations: Map<UUID, Double?>,
    ): CommunityWeaknessProfile? {
        if (cluster.size < minCommunitySize || memberOccurrences.isEmpty()) {
            return null
        }

        val totalOccurrences = memberOccurrences.size
        val distinctGamesCount = memberOccurrences.map { it.game.id }.distinct().size
        val classification =
            if (distinctGamesCount >= 2) {
                CommunityPatternClassification.RECURRING_WEAKNESS
            } else {
                CommunityPatternClassification.SINGLE_GAME_PATTERN
            }

        val lossMetrics = computeLossMetrics(memberOccurrences, occurrenceEvaluations, totalOccurrences)
        val timingProfile = computeTimingProfile(memberOccurrences)
        val formatBreakdown = computeFormatBreakdown(memberOccurrences)

        return CommunityWeaknessProfile(
            clusterId = cluster.id,
            memberPositionCount = cluster.size,
            totalOccurrences = totalOccurrences,
            distinctGamesCount = distinctGamesCount,
            classification = classification,
            mistakeCount = lossMetrics.mistakeCount,
            mistakeFrequency = lossMetrics.mistakeFrequency,
            blunderRate = lossMetrics.blunderRate,
            evaluatedOccurrences = lossMetrics.evaluatedOccurrences,
            unevaluatedOccurrences = lossMetrics.unevaluatedOccurrences,
            evalLossDistribution = lossMetrics.distribution,
            evalLossPercentages = lossMetrics.percentages,
            timingProfile = timingProfile,
            formatBreakdown = formatBreakdown,
        )
    }

    private data class LossMetrics(
        val mistakeCount: Int,
        val mistakeFrequency: Double,
        val blunderRate: Double,
        val evaluatedOccurrences: Int,
        val unevaluatedOccurrences: Int,
        val distribution: Map<EvaluationLossSeverity, Int>,
        val percentages: Map<EvaluationLossSeverity, Double>,
    )

    private fun computeLossMetrics(
        memberOccurrences: List<PositionOccurrence>,
        occurrenceEvaluations: Map<UUID, Double?>,
        totalOccurrences: Int,
    ): LossMetrics {
        val severities =
            memberOccurrences.map { occ ->
                EvaluationLossPolicy.classify(occurrenceEvaluations[occ.id])
            }
        val distribution = EvaluationLossSeverity.entries.associateWith { s -> severities.count { it == s } }
        val unevaluatedOccurrences = distribution[EvaluationLossSeverity.UNEVALUATED] ?: 0
        val evaluatedOccurrences = totalOccurrences - unevaluatedOccurrences
        val blunderCount = distribution[EvaluationLossSeverity.BLUNDER] ?: 0
        val mistakeCount = evaluatedOccurrences - (distribution[EvaluationLossSeverity.NO_CONCERN] ?: 0)

        val percentages =
            if (totalOccurrences > 0) {
                distribution.mapValues { (_, count) ->
                    round((count.toDouble() / totalOccurrences) * 10000.0) / 100.0
                }
            } else {
                distribution.mapValues { 0.0 }
            }

        val mistakeFrequency =
            if (evaluatedOccurrences > 0) {
                round((mistakeCount.toDouble() / evaluatedOccurrences) * 10000.0) / 100.0
            } else {
                0.0
            }

        val blunderRate =
            if (evaluatedOccurrences > 0) {
                round((blunderCount.toDouble() / evaluatedOccurrences) * 10000.0) / 100.0
            } else {
                0.0
            }

        return LossMetrics(
            mistakeCount = mistakeCount,
            mistakeFrequency = mistakeFrequency,
            blunderRate = blunderRate,
            evaluatedOccurrences = evaluatedOccurrences,
            unevaluatedOccurrences = unevaluatedOccurrences,
            distribution = distribution,
            percentages = percentages,
        )
    }

    private fun computeTimingProfile(memberOccurrences: List<PositionOccurrence>): Map<DecisionSeverity, Int> {
        val timingProfile = DecisionSeverity.entries.associateWith { 0 }.toMutableMap()
        for (occ in memberOccurrences) {
            val decisionTime = occ.decisionTimeMs
            val timeControl = TimeControl.fromExternal(occ.game.timeControl)
            val severity =
                if (decisionTime == null) {
                    DecisionSeverity.UNKNOWN
                } else {
                    decisionTimingPolicy.classify(timeControl, decisionTime)
                }
            timingProfile[severity] = (timingProfile[severity] ?: 0) + 1
        }
        return timingProfile
    }

    private fun computeFormatBreakdown(memberOccurrences: List<PositionOccurrence>): Map<String, Int> {
        val formatBreakdown = mutableMapOf<String, Int>()
        for (occ in memberOccurrences) {
            val key = TimeControl.fromExternal(occ.game.timeControl)?.name ?: "UNKNOWN"
            formatBreakdown[key] = (formatBreakdown[key] ?: 0) + 1
        }
        return formatBreakdown
    }
}
