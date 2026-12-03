package com.chessprobe.service

import com.chessprobe.domain.EvaluationLossSeverity
import com.chessprobe.dto.ProgressTrend
import kotlin.math.abs
import kotlin.math.roundToLong

private const val MIN_GAMES = 5
private const val STEADY_PERCENT = 10.0

// A change of exactly 10 percent can come out as 10.000000000000014.
private const val TOLERANCE = 1e-9

/** The trend rule shared by exact-position and cluster progress; see [ProgressTrend]. */
internal fun progressTrend(
    change: Double?,
    gamesBefore: Int,
    gamesAfter: Int,
): ProgressTrend =
    when {
        change == null || gamesBefore < MIN_GAMES || gamesAfter < MIN_GAMES -> ProgressTrend.INSUFFICIENT_DATA
        abs(change) <= STEADY_PERCENT + TOLERANCE -> ProgressTrend.STEADY
        change < 0 -> ProgressTrend.IMPROVING
        else -> ProgressTrend.WORSE
    }

/** The most severe of Blunder and Mistake that [severities] contains, else Inaccuracy. */
internal fun headlineBandOf(severities: Collection<EvaluationLossSeverity>): EvaluationLossSeverity =
    when {
        EvaluationLossSeverity.BLUNDER in severities -> EvaluationLossSeverity.BLUNDER
        EvaluationLossSeverity.MISTAKE in severities -> EvaluationLossSeverity.MISTAKE
        else -> EvaluationLossSeverity.INACCURACY
    }

/** Sort key for "size of the change", rounded so that equal changes with different float noise tie. */
internal fun changeMagnitude(change: Double?): Long? = change?.let { (abs(it) / TOLERANCE).roundToLong() }
