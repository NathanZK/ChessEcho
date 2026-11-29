package com.chessprobe.config

import org.springframework.beans.factory.InitializingBean
import org.springframework.boot.context.properties.ConfigurationProperties

/** What a position's practical score rate is compared against when ranking weaknesses. */
enum class ComparatorMethod {
    /** No comparator; practical evidence cannot be calibrated, so it never adjusts priority. */
    DISABLED,

    /** Compare against the fixed [PracticalEvidenceProperties.comparatorScoreRate]. */
    FIXED_SCORE_RATE,
}

/** How the uncertainty interval around a practical score rate is computed. */
enum class ConfidenceMethod {
    /** No interval; practical evidence cannot be calibrated, so it never adjusts priority. */
    DISABLED,

    /**
     * Wilson score interval over the score rate (win = 1, draw = 0.5, loss = 0), clamped to [0, 1],
     * using [PracticalEvidenceProperties.wilsonZScore].
     */
    BERNOULLI_WILSON_SCORE_POINTS_HALF_DRAW_CONSERVATIVE,
}

/**
 * Policy for letting practical results (how the user actually scored from a position) adjust weakness
 * priority, bound from `chess.weakness.practical.*` and read by `WeaknessPriorityPolicy` and
 * `PracticalEvidenceService`.
 *
 * The defaults are uncalibrated: until every value checked by [isCalibrated] is set, practical
 * evidence is recorded but never changes priority. Validated at startup ([validate]); an invalid
 * combination fails context startup with an [IllegalArgumentException].
 *
 * @property rankingEnabled Lets calibrated practical evidence adjust priority. `true` requires a fully
 *   calibrated configuration.
 * @property sampleFloor Minimum games with a known result before a score rate is assessed; fewer games
 *   give an `INSUFFICIENT` confidence state. At least 1; `null` means uncalibrated.
 * @property comparatorMethod Must be [ComparatorMethod.FIXED_SCORE_RATE] for calibration.
 * @property comparatorScoreRate Expected score rate in [0, 1]. A position is judged `POOR` when the
 *   interval's upper bound is at or below `comparatorScoreRate - meaningfulDifference`, and
 *   `SUCCESSFUL` when its lower bound is at or above `comparatorScoreRate + meaningfulDifference`.
 * @property confidenceMethod Must be the Wilson method for calibration; also stored with each decision.
 * @property wilsonZScore z-value for the Wilson interval (for example 1.96 for 95%). Positive and finite.
 * @property meaningfulDifference Margin in [0, 1] around [comparatorScoreRate]; both
 *   `comparatorScoreRate ± meaningfulDifference` must stay within [0, 1].
 * @property maxPriorityAdjustment Fractional priority change in [0, 1): `POOR` multiplies priority by
 *   `1 + maxPriorityAdjustment`, `SUCCESSFUL` by `1 - maxPriorityAdjustment`.
 * @property observationWindowDays Only games within this many days before the evaluation time count.
 *   Positive; `null` counts all games.
 * @property policyVersion Label stored with each priority decision to identify the policy that produced
 *   it. Must not be blank.
 */
@ConfigurationProperties(prefix = "chess.weakness.practical")
data class PracticalEvidenceProperties(
    val rankingEnabled: Boolean = false,
    val sampleFloor: Int? = null,
    val comparatorMethod: ComparatorMethod = ComparatorMethod.DISABLED,
    val comparatorScoreRate: Double? = null,
    val confidenceMethod: ConfidenceMethod = ConfidenceMethod.DISABLED,
    val wilsonZScore: Double? = null,
    val meaningfulDifference: Double? = null,
    val maxPriorityAdjustment: Double? = null,
    val observationWindowDays: Long? = null,
    val policyVersion: String = "uncalibrated-v1",
) : InitializingBean {
    override fun afterPropertiesSet() {
        validate()
    }

    /**
     * Checks each set value's range, and when [rankingEnabled] is `true`, that the configuration is fully
     * calibrated. Throws [IllegalArgumentException] on the first violation.
     */
    fun validate() {
        require(policyVersion.isNotBlank()) { "policyVersion must not be blank" }
        sampleFloor?.let { require(it >= 1) { "sampleFloor must be at least one" } }
        comparatorScoreRate?.let { requireRate(it, "comparatorScoreRate") }
        wilsonZScore?.let {
            require(it.isFinite() && it > 0.0) { "wilsonZScore must be positive and finite" }
        }
        meaningfulDifference?.let { requireRate(it, "meaningfulDifference") }
        maxPriorityAdjustment?.let {
            require(it.isFinite() && it >= 0.0 && it < 1.0) {
                "maxPriorityAdjustment must be finite and in [0, 1)"
            }
        }
        observationWindowDays?.let {
            require(it > 0) { "observationWindowDays must be positive" }
        }

        if (comparatorScoreRate != null && meaningfulDifference != null) {
            require(comparatorScoreRate - meaningfulDifference >= 0.0) {
                "comparatorScoreRate - meaningfulDifference must be in [0, 1]"
            }
            require(comparatorScoreRate + meaningfulDifference <= 1.0) {
                "comparatorScoreRate + meaningfulDifference must be in [0, 1]"
            }
        }

        if (rankingEnabled) {
            require(comparatorMethod == ComparatorMethod.FIXED_SCORE_RATE) {
                "ranking requires FIXED_SCORE_RATE comparatorMethod"
            }
            require(
                confidenceMethod ==
                    ConfidenceMethod.BERNOULLI_WILSON_SCORE_POINTS_HALF_DRAW_CONSERVATIVE,
            ) {
                "ranking requires BERNOULLI_WILSON_SCORE_POINTS_HALF_DRAW_CONSERVATIVE confidenceMethod"
            }
            requireNotNull(sampleFloor) { "ranking requires sampleFloor" }
            requireNotNull(comparatorScoreRate) { "ranking requires comparatorScoreRate" }
            requireNotNull(wilsonZScore) { "ranking requires wilsonZScore" }
            requireNotNull(meaningfulDifference) { "ranking requires meaningfulDifference" }
            requireNotNull(maxPriorityAdjustment) { "ranking requires maxPriorityAdjustment" }
        }
    }

    /**
     * Whether every value needed to assess practical evidence is set (both methods enabled and all
     * thresholds non-null). [observationWindowDays] and [rankingEnabled] are not considered.
     */
    fun isCalibrated(): Boolean =
        sampleFloor != null &&
            comparatorMethod == ComparatorMethod.FIXED_SCORE_RATE &&
            comparatorScoreRate != null &&
            confidenceMethod ==
            ConfidenceMethod.BERNOULLI_WILSON_SCORE_POINTS_HALF_DRAW_CONSERVATIVE &&
            wilsonZScore != null &&
            meaningfulDifference != null &&
            maxPriorityAdjustment != null

    private fun requireRate(
        value: Double,
        name: String,
    ) {
        require(value.isFinite() && value in 0.0..1.0) {
            "$name must be finite and in [0, 1]"
        }
    }
}
