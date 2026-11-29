package com.chessprobe.domain

/**
 * Severity of a position's evaluation loss in pawns, assigned by `EvaluationLossPolicy.classifySeverity`.
 *
 * A missing or NaN loss, or one below 0.30, is `NO_CONCERN`.
 */
enum class PositionWeaknessSeverity {
    NO_CONCERN,
    MINOR,
    SIGNIFICANT,
    CRITICAL,
}
