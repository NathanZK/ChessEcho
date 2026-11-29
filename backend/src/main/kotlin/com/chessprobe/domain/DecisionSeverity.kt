package com.chessprobe.domain

/**
 * How concerning the time a player spent on a move was, relative to per-[TimeControl] thresholds in
 * `DecisionTimingPolicy`.
 *
 * `UNKNOWN` means the time control or decision time was missing or invalid, so no classification was made.
 */
enum class DecisionSeverity {
    NO_CONCERN,
    MINOR,
    SIGNIFICANT,
    CRITICAL,
    UNKNOWN,
}
