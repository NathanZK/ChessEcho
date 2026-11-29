package com.chessprobe.dto

import java.time.Instant
import java.util.UUID

/**
 * Body of `GET /api/positions/{positionId}/progress`: how the user's results at a position changed after solving
 * its puzzle.
 *
 * [excludedUndatedEncounters] counts encounters from games without a play date, left out of every rate.
 * [mistakeRateChange] and [winRateChange] are relative changes in percent from the baseline to the latest measured
 * interval; `null` without a baseline, a measured interval, or a non-zero baseline rate. [assessment] is a
 * user-facing sentence summarizing both trends.
 */
data class ProgressResponse(
    val positionId: UUID,
    val playerColor: String,
    val baseline: ProgressBaseline?,
    val points: List<ProgressPoint>,
    val currentIntervalState: ProgressIntervalState,
    val excludedUndatedEncounters: Int,
    val mistakeRateChange: Double?,
    val winRateChange: Double?,
    val assessment: String,
)

/** Mistake and win rates (percentages) from encounters before the first solved puzzle on the position. */
data class ProgressBaseline(
    val occurredAt: Instant,
    val mistakeRate: Double,
    val winRate: Double,
    val sourceEncounterCount: Int,
)

/**
 * Rates (percentages) over the encounters in one interval that starts at a solved puzzle ([checkpointId]); [open]
 * marks the latest, still-growing interval.
 */
data class ProgressPoint(
    val checkpointId: UUID,
    val occurredAt: Instant,
    val mistakeRate: Double,
    val winRate: Double,
    val attempts: Int,
    val open: Boolean,
)

/**
 * State of the latest interval: no solved puzzle yet, an interval opened but with no encounters yet, or an open
 * interval with measured encounters.
 */
enum class ProgressIntervalState {
    NO_CHECKPOINT,
    OPEN_AWAITING_EVIDENCE,
    MEASURED_OPEN,
}
