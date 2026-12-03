package com.chessprobe.service.clustering

import com.chessprobe.domain.CommunityPatternClassification
import com.chessprobe.domain.EvaluationLossSeverity
import com.chessprobe.domain.PositionOccurrence
import com.chessprobe.domain.PracticalOutcome
import com.chessprobe.domain.TimeControl
import com.chessprobe.domain.clustering.PositionCluster
import com.chessprobe.dto.ClusterResults
import com.chessprobe.dto.ErrorRates
import com.chessprobe.dto.TimeControlDecisionStats
import com.chessprobe.service.DecisionTimingPolicy
import com.chessprobe.service.EvaluationLossPolicy
import com.chessprobe.service.GameOutcomeNormalizer
import org.springframework.beans.factory.annotation.Value
import org.springframework.stereotype.Service
import java.math.BigDecimal
import java.math.MathContext
import java.util.UUID
import kotlin.math.roundToLong

/**
 * Mistake, timing, result and format statistics over all occurrences of a cluster's member positions.
 *
 * An error is an evaluated occurrence losing 0.30 pawns or more.
 */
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
    /** Number of errors. */
    val mistakeCount: Int,
    /** Error band shares of [evaluatedOccurrences]; null if none is evaluated. */
    val rates: ErrorRates?,
    /** Occurrences with a usable eval loss (not UNEVALUATED). */
    val evaluatedOccurrences: Int,
    /** Occurrences whose eval loss is missing, negative or non-finite. */
    val unevaluatedOccurrences: Int,
    /** Occurrence count per severity, with every [EvaluationLossSeverity] present (including UNEVALUATED). */
    val evalLossDistribution: Map<EvaluationLossSeverity, Int>,
    /** The four evaluated severities as percentages (0-100, unrounded) of [evaluatedOccurrences]; null if none. */
    val evalLossPercentages: Map<EvaluationLossSeverity, Double>?,
    /** Mean loss of the errors, in pawns; null without an error. */
    val meanMistakeLoss: Double?,
    /** Band of [meanMistakeLoss]. */
    val criticality: EvaluationLossSeverity?,
    /** Average think time per known time control, over occurrences with a clock reading. */
    val timeControlDecisionStats: List<TimeControlDecisionStats>,
    /** Results of the distinct games, from the account's side. */
    val results: ClusterResults,
    /** Occurrence count per time-control name, `UNKNOWN` when the game's time control is unrecognised. */
    val formatBreakdown: Map<String, Int>,
)

/**
 * Turns a cluster's member occurrences into a [CommunityWeaknessProfile]. Pure computation; no persistence.
 *
 * Clusters smaller than `chessprobe.weakness.community.min-size` (default 10) are not profiled.
 */
@Service
class CommunityWeaknessService(
    private val decisionTimingPolicy: DecisionTimingPolicy,
    private val gameOutcomeNormalizer: GameOutcomeNormalizer,
    @Value("\${chessprobe.weakness.community.min-size:10}")
    private val minCommunitySize: Int = 10,
) {
    /**
     * Profiles [cluster] from [memberOccurrences], classifying each occurrence's eval loss (pawns, keyed by
     * occurrence id in [occurrenceEvaluations]; missing or null means unevaluated) with `EvaluationLossPolicy`.
     * [accountUsername] is the player whose side game results are read from.
     *
     * Returns null when the cluster is below the minimum size or has no occurrences.
     */
    fun profileCommunity(
        cluster: PositionCluster,
        memberOccurrences: List<PositionOccurrence>,
        occurrenceEvaluations: Map<UUID, Double?>,
        accountUsername: String,
    ): CommunityWeaknessProfile? {
        if (cluster.size < minCommunitySize || memberOccurrences.isEmpty()) {
            return null
        }

        val distinctGamesCount = memberOccurrences.map { it.game.id }.distinct().size
        val classification =
            if (distinctGamesCount >= 2) {
                CommunityPatternClassification.RECURRING_WEAKNESS
            } else {
                CommunityPatternClassification.SINGLE_GAME_PATTERN
            }

        val severities = memberOccurrences.map { EvaluationLossPolicy.classify(occurrenceEvaluations[it.id]) }
        val distribution = EvaluationLossSeverity.entries.associateWith { s -> severities.count { it == s } }
        val unevaluated = distribution.getValue(EvaluationLossSeverity.UNEVALUATED)
        val evaluated = memberOccurrences.size - unevaluated
        val percentages =
            if (evaluated == 0) {
                null
            } else {
                distribution
                    .filterKeys { it != EvaluationLossSeverity.UNEVALUATED }
                    .mapValues { (_, count) -> count * PERCENT / evaluated }
            }
        val meanMistakeLoss = meanErrorLoss(memberOccurrences.mapNotNull { occurrenceEvaluations[it.id] })

        return CommunityWeaknessProfile(
            clusterId = cluster.id,
            memberPositionCount = cluster.size,
            totalOccurrences = memberOccurrences.size,
            distinctGamesCount = distinctGamesCount,
            classification = classification,
            mistakeCount = evaluated - distribution.getValue(EvaluationLossSeverity.NO_CONCERN),
            rates =
                percentages?.let {
                    ErrorRates(
                        inaccuracy = it.getValue(EvaluationLossSeverity.INACCURACY),
                        mistake = it.getValue(EvaluationLossSeverity.MISTAKE),
                        blunder = it.getValue(EvaluationLossSeverity.BLUNDER),
                    )
                },
            evaluatedOccurrences = evaluated,
            unevaluatedOccurrences = unevaluated,
            evalLossDistribution = distribution,
            evalLossPercentages = percentages,
            meanMistakeLoss = meanMistakeLoss,
            criticality = meanMistakeLoss?.let { EvaluationLossPolicy.classify(it) },
            timeControlDecisionStats = decisionStats(memberOccurrences),
            results = results(memberOccurrences, accountUsername),
            formatBreakdown = formatBreakdown(memberOccurrences),
        )
    }

    private fun decisionStats(occurrences: List<PositionOccurrence>): List<TimeControlDecisionStats> =
        occurrences
            .mapNotNull { occ ->
                val timeControl = TimeControl.fromExternal(occ.game.timeControl) ?: return@mapNotNull null
                occ.decisionTimeMs?.let { timeControl to it }
            }.groupBy({ it.first }, { it.second })
            .toSortedMap()
            .map { (timeControl, times) ->
                val average = times.average().roundToLong()
                TimeControlDecisionStats(timeControl, times.size, average, decisionTimingPolicy.classify(timeControl, average))
            }

    private fun results(
        occurrences: List<PositionOccurrence>,
        accountUsername: String,
    ): ClusterResults {
        val outcomes =
            occurrences
                .distinctBy { it.game.id }
                .mapNotNull { gameOutcomeNormalizer.normalize(it.game, it.playerColor, accountUsername).outcome }
        val wins = outcomes.count { it == PracticalOutcome.WIN }
        val draws = outcomes.count { it == PracticalOutcome.DRAW }
        return ClusterResults(
            wins = wins,
            draws = draws,
            losses = outcomes.size - wins - draws,
            scoreRate = if (outcomes.isEmpty()) null else (wins + draws / 2.0) * PERCENT / outcomes.size,
        )
    }

    private fun formatBreakdown(occurrences: List<PositionOccurrence>): Map<String, Int> =
        occurrences.groupingBy { TimeControl.fromExternal(it.game.timeControl)?.name ?: "UNKNOWN" }.eachCount()

    /** Unit constant for percentage fields. */
    private companion object {
        const val PERCENT = 100.0
    }
}

/** Mean of the losses that are errors (inaccuracy or worse), in pawns; null without one. */
internal fun meanErrorLoss(losses: List<Double>): Double? {
    val errors = losses.filter { it.isFinite() && it >= EvaluationLossPolicy.THRESHOLD_INACCURACY }
    if (errors.isEmpty()) return null
    // Decimal arithmetic: a binary mean of 0.7 and 0.9 can land just under the 0.80 Mistake threshold.
    return errors
        .sumOf { BigDecimal.valueOf(it) }
        .divide(BigDecimal.valueOf(errors.size.toLong()), MathContext.DECIMAL64)
        .toDouble()
}
