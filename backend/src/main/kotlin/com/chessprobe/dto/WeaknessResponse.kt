package com.chessprobe.dto

import com.chessprobe.domain.EvaluationLossSeverity
import com.chessprobe.service.EvidenceCombination
import com.chessprobe.service.ObjectiveEvidenceState
import com.fasterxml.jackson.annotation.JsonInclude
import java.time.Instant
import java.util.UUID

/**
 * A position where the user repeatedly loses evaluation.
 *
 * [timesReached] counts every occurrence, including moves not yet evaluated. [mistakeRate] is the percentage of
 * [timesReached] in which the user made a mistake, and [averageLoss] the mean loss in pawns over those mistakes.
 * [lastSeenAt] is the newest played date, `null` when no game is dated. [headlineBand] is the most severe band
 * (`INACCURACY`, `MISTAKE` or `BLUNDER`) of any occurrence, `null` when none reaches `INACCURACY`. [gameUrls] links up to 10 games where the mistake was made. [openingContext] is
 * the ECO opening of the mistake games, `null` unless all of them agree on one. [evalCp] is the position's
 * evaluation in centipawns, `null` when unknown or a mate score. [timeControlStats] and [phaseStats] break the
 * statistics down per time control and per game phase; each is omitted when empty.
 */
@JsonInclude(JsonInclude.Include.ALWAYS)
data class WeaknessResponse(
    val positionId: UUID,
    val fen: String,
    val timesReached: Int,
    val mistakeCount: Int,
    val mistakeRate: Double,
    val averageLoss: Double,
    val priority: Double,
    val bestMove: String?,
    val acceptableMoves: List<AcceptableMove>,
    val movesPlayed: List<MoveBreakdown>,
    val gameUrls: List<String> = emptyList(),
    val openingContext: OpeningContext? = null,
    val evalCp: Int? = null,
    val lastSeenAt: Instant? = null,
    val headlineBand: EvaluationLossSeverity? = null,
    val playerColor: String,
    val recommendationPriority: Double,
    val objectiveEvidenceState: ObjectiveEvidenceState,
    val evidenceCombination: EvidenceCombination?,
    val practicalEvidence: PracticalEvidenceResponse,
    @JsonInclude(JsonInclude.Include.NON_NULL)
    val timeControlStats: Map<String, TimeControlStats>? = null,
    @JsonInclude(JsonInclude.Include.NON_NULL)
    val phaseStats: Map<String, PhaseStats>? = null,
)

/**
 * Weakness statistics within one time control.
 *
 * [mistakeRate] is the fraction of [timesReached] with a mistake, in [0, 1]; [averageLoss] is the mean loss in pawns
 * over the mistakes, 0 when there are none. [scoreRate] is `(wins + 0.5 * draws) / eligibleGames` in [0, 1]; the
 * game-result fields are `null` when not computed.
 */
data class TimeControlStats(
    val timesReached: Int,
    val mistakeCount: Int,
    val mistakeRate: Double,
    val averageLoss: Double,
    val eligibleGames: Int? = null,
    val wins: Int? = null,
    val draws: Int? = null,
    val losses: Int? = null,
    val scoreRate: Double? = null,
)

/**
 * Weakness statistics within one game phase: [mistakeRate] is the fraction of [timesReached] with a mistake, in
 * [0, 1]; [averageLoss] is the mean loss in pawns over the mistakes, 0 when there are none.
 */
data class PhaseStats(
    val timesReached: Int,
    val mistakeCount: Int,
    val mistakeRate: Double,
    val averageLoss: Double,
)

/** ECO opening code and its Chess.com opening page, read from the games' PGN headers. */
data class OpeningContext(
    val eco: String,
    val ecoUrl: String,
)
