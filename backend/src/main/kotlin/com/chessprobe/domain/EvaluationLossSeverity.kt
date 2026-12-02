package com.chessprobe.domain

/**
 * Band of a move's evaluation loss in pawns, assigned by `EvaluationLossPolicy.classify`.
 *
 * Ordered from least to most severe. `NO_CONCERN` is a loss below 0.30 pawns, `INACCURACY` 0.30 up to 0.80,
 * `MISTAKE` 0.80 up to 1.50 and `BLUNDER` 1.50 or more. `UNEVALUATED` means the loss is missing, non-finite or
 * negative.
 */
enum class EvaluationLossSeverity {
    NO_CONCERN,
    INACCURACY,
    MISTAKE,
    BLUNDER,
    UNEVALUATED,
}
