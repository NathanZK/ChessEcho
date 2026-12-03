package com.chessprobe.domain

/** Game result from the account's side. */
enum class PracticalOutcome {
    /** The account's side won. */
    WIN,

    /** The game was drawn. */
    DRAW,

    /** The account's side lost (including resignation, timeout, abandonment). */
    LOSS,
}
