package com.chessprobe.domain

/**
 * Per-time-control decision-time cut-offs in milliseconds, ascending; each is the inclusive lower
 * bound of its severity.
 *
 * @property minorMs time from which a decision is MINOR (below it: NO_CONCERN).
 * @property significantMs time from which a decision is SIGNIFICANT.
 * @property criticalMs time from which a decision is CRITICAL.
 */
data class TimeControlThresholds(
    val minorMs: Long,
    val significantMs: Long,
    val criticalMs: Long,
)

/** The [TimeControlThresholds] of all four speeds, for queries that judge each game by its own speed. */
data class SpeedThresholds(
    val bullet: TimeControlThresholds,
    val blitz: TimeControlThresholds,
    val rapid: TimeControlThresholds,
    val classical: TimeControlThresholds,
)
