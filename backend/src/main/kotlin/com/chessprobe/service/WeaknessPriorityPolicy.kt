package com.chessprobe.service

import com.chessprobe.config.ComparatorMethod
import com.chessprobe.config.ConfidenceMethod
import com.chessprobe.config.PracticalEvidenceProperties
import org.springframework.stereotype.Component
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sqrt

/** What the engine says about the player's moves at a position, input to [WeaknessPriorityPolicy.combine]. */
enum class ObjectiveEvidenceState {
    /** Engine analysis shows the player's moves lose material evaluation (an objective weakness). */
    INACCURATE,

    /** Engine analysis does not flag the player's moves as weak. */
    REASONABLE,
}

/** Verdict on the player's game results at a position against the configured comparator score rate. */
enum class PracticalAssessment {
    /** The Wilson upper bound is at or below `comparator - meaningfulDifference`; raises priority. */
    POOR,

    /** The Wilson lower bound is at or above `comparator + meaningfulDifference`; lowers priority. */
    SUCCESSFUL,
}

/** Whether game-result evidence is strong enough to change a weakness's priority. */
enum class PracticalConfidenceState {
    /** Fewer eligible games than the configured sample floor. */
    INSUFFICIENT,

    /**
     * Default when the policy is not calibrated/enabled, the score rate is unusable, or the interval straddles
     * the comparator band.
     */
    INCONCLUSIVE,

    /** The confidence interval clears the comparator band, so a [PracticalAssessment] is available. */
    RANKING_ELIGIBLE,
}

/** How engine ([ObjectiveEvidenceState]) and game-result ([PracticalAssessment]) evidence agree. */
enum class EvidenceCombination {
    /** Inaccurate moves and poor results: both sources agree it is a weakness. */
    CORROBORATED_OBJECTIVE_WEAKNESS,

    /** Inaccurate moves but successful results in practice. */
    OBJECTIVE_WEAKNESS_PRACTICALLY_SUCCESSFUL,

    /** Reasonable moves but poor results. */
    PRACTICAL_CONCERN,

    /** Reasonable moves and successful results. */
    NO_CORROBORATED_WEAKNESS,
}

/** Whether [PracticalEvidenceProperties] allow practical evidence to adjust priority. */
enum class PracticalConfigurationState {
    /**
     * A calibration value (sample floor, comparator, Wilson z, difference, adjustment) is unset; evidence is
     * ignored.
     */
    UNCALIBRATED,

    /** Calibrated, but `rankingEnabled` is false; evidence is ignored. */
    DISABLED,

    /** Calibrated and enabled; evidence may adjust priority. */
    CALIBRATED,
}

/**
 * Result of [WeaknessPriorityPolicy.evaluate], with the configuration used so the decision can be audited.
 *
 * @property recommendationPriority objective priority, multiplied by `1 ± maxPriorityAdjustment` only when
 *   [rankingApplied].
 * @property confidenceState strength of the practical evidence.
 * @property confidenceMethod configured interval method.
 * @property confidenceLowerBound Wilson lower bound of the score rate in [0, 1]; `null` when not computed.
 * @property confidenceUpperBound Wilson upper bound of the score rate in [0, 1]; `null` when not computed.
 * @property practicalAssessment `null` unless [confidenceState] is [PracticalConfidenceState.RANKING_ELIGIBLE].
 * @property evidenceCombination `null` unless [rankingApplied].
 * @property configurationState configuration state at decision time.
 * @property rankingApplied true when practical evidence changed [recommendationPriority].
 * @property comparatorMethod configured comparator method.
 * @property comparatorScoreRate configured comparator score rate in [0, 1]; `null` when unset.
 * @property sampleFloor configured minimum eligible games; `null` when unset.
 * @property meaningfulDifference configured half-width of the comparator band; `null` when unset.
 * @property observationWindowDays configured evidence window in days; `null` means all games.
 * @property policyVersion configured label of the policy that produced this decision.
 */
data class WeaknessPriorityDecision(
    val recommendationPriority: Double,
    val confidenceState: PracticalConfidenceState,
    val confidenceMethod: ConfidenceMethod,
    val confidenceLowerBound: Double?,
    val confidenceUpperBound: Double?,
    val practicalAssessment: PracticalAssessment?,
    val evidenceCombination: EvidenceCombination?,
    val configurationState: PracticalConfigurationState,
    val rankingApplied: Boolean,
    val comparatorMethod: ComparatorMethod,
    val comparatorScoreRate: Double?,
    val sampleFloor: Int?,
    val meaningfulDifference: Double?,
    val observationWindowDays: Long?,
    val policyVersion: String,
)

/**
 * Adjusts a weakness's objective (engine-based) priority using game-result evidence, when
 * [PracticalEvidenceProperties] are calibrated and ranking is enabled. Stateless; invalid properties fail bean
 * creation with [IllegalArgumentException].
 */
@Component
class WeaknessPriorityPolicy(
    private val properties: PracticalEvidenceProperties,
) {
    /** Configured `rankingEnabled`; evidence adjusts priority only when this is true and the policy is calibrated. */
    val rankingEnabled: Boolean
        get() = properties.rankingEnabled

    /** Configured policy label stored on each decision. */
    val policyVersion: String
        get() = properties.policyVersion

    init {
        properties.validate()
    }

    /**
     * Decides the recommendation priority for one weakness. Without [practicalEvidence], or when [assess] is not
     * [PracticalConfidenceState.RANKING_ELIGIBLE], the priority is [objectivePriority] unchanged; otherwise it is
     * [combine]d and carries the confidence bounds from [assess].
     */
    fun evaluate(
        objectiveEvidenceState: ObjectiveEvidenceState,
        objectivePriority: Double,
        practicalEvidence: PracticalEvidenceSummary?,
    ): WeaknessPriorityDecision {
        if (practicalEvidence == null) {
            return baseDecision(objectivePriority)
        }

        val assessment = assess(practicalEvidence)
        val practicalAssessment = assessment.practicalAssessment
        if (
            assessment.confidenceState != PracticalConfidenceState.RANKING_ELIGIBLE ||
            practicalAssessment == null
        ) {
            return assessment.copy(recommendationPriority = objectivePriority)
        }

        val combined = combine(objectiveEvidenceState, objectivePriority, practicalAssessment)
        return combined.copy(
            confidenceState = assessment.confidenceState,
            confidenceLowerBound = assessment.confidenceLowerBound,
            confidenceUpperBound = assessment.confidenceUpperBound,
        )
    }

    /**
     * Classifies [practicalEvidence] with a Wilson score interval (draws count half) against the comparator band.
     * The returned decision's `recommendationPriority` is 0.0 and must not be used as a priority.
     */
    fun assess(practicalEvidence: PracticalEvidenceSummary): WeaknessPriorityDecision {
        val configurationState = configurationState()
        if (configurationState != PracticalConfigurationState.CALIBRATED) {
            return baseDecision(
                objectivePriority = 0.0,
                configurationState = configurationState,
            )
        }

        val sampleFloor = requireNotNull(properties.sampleFloor)
        if (practicalEvidence.eligibleGames < sampleFloor) {
            return baseDecision(
                objectivePriority = 0.0,
                confidenceState = PracticalConfidenceState.INSUFFICIENT,
                configurationState = configurationState,
            )
        }

        val scoreRate = practicalEvidence.scoreRate
        if (scoreRate == null || !scoreRate.isFinite() || scoreRate !in 0.0..1.0) {
            return baseDecision(
                objectivePriority = 0.0,
                configurationState = configurationState,
            )
        }

        val (lowerBound, upperBound) =
            wilsonBounds(
                scoreRate = scoreRate,
                sampleSize = practicalEvidence.eligibleGames,
                zScore = requireNotNull(properties.wilsonZScore),
            )
        val comparator = requireNotNull(properties.comparatorScoreRate)
        val difference = requireNotNull(properties.meaningfulDifference)
        val practicalAssessment =
            when {
                upperBound <= comparator - difference -> PracticalAssessment.POOR
                lowerBound >= comparator + difference -> PracticalAssessment.SUCCESSFUL
                else -> null
            }

        return baseDecision(
            objectivePriority = 0.0,
            confidenceState =
                if (practicalAssessment == null) {
                    PracticalConfidenceState.INCONCLUSIVE
                } else {
                    PracticalConfidenceState.RANKING_ELIGIBLE
                },
            confidenceLowerBound = lowerBound,
            confidenceUpperBound = upperBound,
            practicalAssessment = practicalAssessment,
            configurationState = configurationState,
        )
    }

    /**
     * Multiplies [objectivePriority] by `1 + maxPriorityAdjustment` for [PracticalAssessment.POOR] or
     * `1 - maxPriorityAdjustment` for [PracticalAssessment.SUCCESSFUL] and labels the [EvidenceCombination]. Returns
     * [objectivePriority] unchanged when the policy is not calibrated and enabled.
     */
    fun combine(
        objectiveEvidenceState: ObjectiveEvidenceState,
        objectivePriority: Double,
        practicalAssessment: PracticalAssessment,
    ): WeaknessPriorityDecision {
        if (configurationState() != PracticalConfigurationState.CALIBRATED) {
            return baseDecision(objectivePriority)
        }

        val adjustment = requireNotNull(properties.maxPriorityAdjustment)
        val multiplier =
            when (practicalAssessment) {
                PracticalAssessment.POOR -> 1.0 + adjustment
                PracticalAssessment.SUCCESSFUL -> 1.0 - adjustment
            }
        val evidenceCombination =
            when (objectiveEvidenceState to practicalAssessment) {
                ObjectiveEvidenceState.INACCURATE to PracticalAssessment.POOR ->
                    EvidenceCombination.CORROBORATED_OBJECTIVE_WEAKNESS

                ObjectiveEvidenceState.INACCURATE to PracticalAssessment.SUCCESSFUL ->
                    EvidenceCombination.OBJECTIVE_WEAKNESS_PRACTICALLY_SUCCESSFUL

                ObjectiveEvidenceState.REASONABLE to PracticalAssessment.POOR ->
                    EvidenceCombination.PRACTICAL_CONCERN

                ObjectiveEvidenceState.REASONABLE to PracticalAssessment.SUCCESSFUL ->
                    EvidenceCombination.NO_CORROBORATED_WEAKNESS

                else -> error("Unsupported objective/practical evidence combination")
            }

        return baseDecision(
            objectivePriority = objectivePriority * multiplier,
            confidenceState = PracticalConfidenceState.RANKING_ELIGIBLE,
            practicalAssessment = practicalAssessment,
            evidenceCombination = evidenceCombination,
            configurationState = PracticalConfigurationState.CALIBRATED,
            rankingApplied = true,
        )
    }

    private fun configurationState(): PracticalConfigurationState =
        when {
            !properties.isCalibrated() -> PracticalConfigurationState.UNCALIBRATED
            !properties.rankingEnabled -> PracticalConfigurationState.DISABLED
            else -> PracticalConfigurationState.CALIBRATED
        }

    private fun baseDecision(
        objectivePriority: Double,
        confidenceState: PracticalConfidenceState = PracticalConfidenceState.INCONCLUSIVE,
        confidenceLowerBound: Double? = null,
        confidenceUpperBound: Double? = null,
        practicalAssessment: PracticalAssessment? = null,
        evidenceCombination: EvidenceCombination? = null,
        configurationState: PracticalConfigurationState = configurationState(),
        rankingApplied: Boolean = false,
    ): WeaknessPriorityDecision =
        WeaknessPriorityDecision(
            recommendationPriority = objectivePriority,
            confidenceState = confidenceState,
            confidenceMethod = properties.confidenceMethod,
            confidenceLowerBound = confidenceLowerBound,
            confidenceUpperBound = confidenceUpperBound,
            practicalAssessment = practicalAssessment,
            evidenceCombination = evidenceCombination,
            configurationState = configurationState,
            rankingApplied = rankingApplied,
            comparatorMethod = properties.comparatorMethod,
            comparatorScoreRate = properties.comparatorScoreRate,
            sampleFloor = properties.sampleFloor,
            meaningfulDifference = properties.meaningfulDifference,
            observationWindowDays = properties.observationWindowDays,
            policyVersion = properties.policyVersion,
        )

    private fun wilsonBounds(
        scoreRate: Double,
        sampleSize: Int,
        zScore: Double,
    ): Pair<Double, Double> {
        val size = sampleSize.toDouble()
        val zSquared = zScore * zScore
        val denominator = 1.0 + zSquared / size
        val center = (scoreRate + zSquared / (2.0 * size)) / denominator
        val margin =
            zScore *
                sqrt((scoreRate * (1.0 - scoreRate) + zSquared / (4.0 * size)) / size) /
                denominator
        return max(0.0, center - margin) to min(1.0, center + margin)
    }
}
