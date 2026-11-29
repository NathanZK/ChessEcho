package com.chessprobe.domain

/**
 * Severity of a move by its evaluation loss in pawns, assigned by `EvaluationLossPolicy.classifyMistakeSeverity`.
 *
 * Ordered from least to most severe; `UNEVALUATED` means the loss was missing, non-finite or negative.
 */
enum class MistakeSeverity {
    NO_CONCERN,
    MINOR,
    MODERATE,
    SIGNIFICANT,
    SEVERE,
    UNEVALUATED,
}
