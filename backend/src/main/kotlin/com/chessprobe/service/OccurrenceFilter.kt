package com.chessprobe.service

import com.chessprobe.domain.GamePhase
import com.chessprobe.domain.TimeControl

/**
 * Which occurrences of a position count: those played in [phase] and at [timeControl]; `null` accepts any. A game
 * whose time control maps to no [TimeControl] (such as daily) never matches a [timeControl].
 */
data class OccurrenceFilter(
    val phase: GamePhase? = null,
    val timeControl: TimeControl? = null,
)
