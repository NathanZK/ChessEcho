package com.chessprobe.dto

import com.chessprobe.config.ComparatorMethod
import com.chessprobe.config.ConfidenceMethod
import com.chessprobe.service.PracticalAssessment
import com.chessprobe.service.PracticalConfidenceState
import com.chessprobe.service.PracticalConfigurationState
import com.fasterxml.jackson.annotation.JsonInclude

/**
 * Whether practical evidence covers every game reaching the position (`POSITION`) or only games where a specific move
 * was played from it (`DECISION`).
 */
enum class PracticalEvidenceScopeType {
    POSITION,
    DECISION,
}

/** The population of games practical evidence is drawn from; currently all imported standard time controls. */
enum class PracticalEvidenceCohort {
    STANDARD_ALL_IMPORTED_TIME_CONTROLS,
}

/**
 * Game-result evidence for a weakness and the priority policy's verdict on it, as embedded in weakness and puzzle
 * responses.
 *
 * Counts follow `PracticalEvidenceSummary`, each game counted once. The comparator, confidence and assessment fields
 * come from the weakness priority policy and are `null` when it could not compute them.
 *
 * [decisionSan] is the move this evidence is about (`null` for [PracticalEvidenceScopeType.POSITION]). [scoreRate]
 * is `(wins + 0.5 * draws) / eligibleGames` in [0, 1], `null` with no eligible games. [rankingApplied] says whether
 * this evidence changed the weakness's ranking.
 */
@JsonInclude(JsonInclude.Include.ALWAYS)
data class PracticalEvidenceResponse(
    val scope: PracticalEvidenceScopeType,
    val decisionSan: String?,
    val candidateGames: Int,
    val eligibleGames: Int,
    val ineligibleGames: Int,
    val excludedGames: Int,
    val wins: Int,
    val draws: Int,
    val losses: Int,
    val sideCorroborationConflictGames: Int,
    val scoreRate: Double?,
    val comparatorMethod: ComparatorMethod,
    val comparatorScoreRate: Double?,
    val confidenceMethod: ConfidenceMethod,
    val confidenceLowerBound: Double?,
    val confidenceUpperBound: Double?,
    val confidenceState: PracticalConfidenceState,
    val practicalAssessment: PracticalAssessment?,
    val sampleFloor: Int?,
    val meaningfulDifference: Double?,
    val observationWindowDays: Long?,
    val cohort: PracticalEvidenceCohort,
    val policyVersion: String,
    val configurationState: PracticalConfigurationState,
    val rankingApplied: Boolean,
)
