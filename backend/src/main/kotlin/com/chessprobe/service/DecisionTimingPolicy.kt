package com.chessprobe.service

import com.chessprobe.domain.DecisionSeverity
import com.chessprobe.domain.TimeControl
import org.springframework.stereotype.Component

/**
 * Half-open decision-time window `[minMs, maxMs)` in milliseconds.
 *
 * @property minMs inclusive lower bound, >= 0.
 * @property maxMs exclusive upper bound; null means unbounded.
 */
data class SeverityRangeMs(
    val minMs: Long,
    val maxMs: Long?,
) {
    /** True when the window can match no time, i.e. [maxMs] is set and not above [minMs]. */
    val isEmpty: Boolean
        get() = maxMs != null && minMs >= maxMs
}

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

/** Classifies how long a player spent on a move into a [DecisionSeverity], scaled by [TimeControl]. */
@Component
class DecisionTimingPolicy {
    /**
     * Maps [decisionTimeMs] (time spent on the move, ms) to a severity; longer thinks are more severe.
     *
     * Returns `UNKNOWN` when [timeControl] is null or has no thresholds, or [decisionTimeMs] is negative.
     */
    fun classify(
        timeControl: TimeControl?,
        decisionTimeMs: Long,
    ): DecisionSeverity {
        if (timeControl == null || decisionTimeMs < 0) {
            return DecisionSeverity.UNKNOWN
        }
        val thresholds = THRESHOLDS[timeControl] ?: return DecisionSeverity.UNKNOWN

        return when {
            decisionTimeMs < thresholds.minorMs -> DecisionSeverity.NO_CONCERN
            decisionTimeMs < thresholds.significantMs -> DecisionSeverity.MINOR
            decisionTimeMs < thresholds.criticalMs -> DecisionSeverity.SIGNIFICANT
            else -> DecisionSeverity.CRITICAL
        }
    }

    /**
     * Returns the decision-time window that [classify] maps to [severity] for [timeControl].
     *
     * Null inputs, `UNKNOWN` or an unconfigured time control yield the unrestricted window `[0, ∞)`.
     */
    fun severityRangeMs(
        timeControl: TimeControl?,
        severity: DecisionSeverity?,
    ): SeverityRangeMs {
        if (timeControl == null || severity == null || severity == DecisionSeverity.UNKNOWN) {
            return SeverityRangeMs(0L, null)
        }
        val thresholds = THRESHOLDS[timeControl] ?: return SeverityRangeMs(0L, null)

        return when (severity) {
            DecisionSeverity.NO_CONCERN -> SeverityRangeMs(0L, thresholds.minorMs)
            DecisionSeverity.MINOR -> SeverityRangeMs(thresholds.minorMs, thresholds.significantMs)
            DecisionSeverity.SIGNIFICANT -> SeverityRangeMs(thresholds.significantMs, thresholds.criticalMs)
            DecisionSeverity.CRITICAL -> SeverityRangeMs(thresholds.criticalMs, null)
            DecisionSeverity.UNKNOWN -> SeverityRangeMs(0L, null)
        }
    }

    /**
     * Intersects the [severityRangeMs] window with a user-chosen minimum think time.
     *
     * [userMinDurationSeconds] is in seconds; null or negative means no minimum. The result may be
     * [SeverityRangeMs.isEmpty] when that minimum exceeds the severity's upper bound.
     */
    fun calculateEffectiveBounds(
        userMinDurationSeconds: Int?,
        severity: DecisionSeverity?,
        timeControl: TimeControl?,
    ): SeverityRangeMs {
        val userMinMs = (userMinDurationSeconds ?: 0).coerceAtLeast(0) * MS_PER_SECOND
        val severityRange = severityRangeMs(timeControl, severity)
        return SeverityRangeMs(
            minMs = maxOf(userMinMs, severityRange.minMs),
            maxMs = severityRange.maxMs,
        )
    }

    /**
     * Think-time thresholds, in milliseconds per time control, from which a decision is MINOR, SIGNIFICANT or CRITICAL.
     *
     * Each tier starts at its threshold (inclusive); [MS_PER_SECOND] converts the seconds-based user minimum.
     */
    companion object {
        /** Converts the seconds-based user minimum in [calculateEffectiveBounds] to milliseconds. */
        const val MS_PER_SECOND = 1_000L

        /** Bullet: think time in ms from which a decision is MINOR. */
        const val BULLET_MINOR_MS = 5_000L

        /** Bullet: think time in ms from which a decision is SIGNIFICANT. */
        const val BULLET_SIGNIFICANT_MS = 10_000L

        /** Bullet: think time in ms from which a decision is CRITICAL. */
        const val BULLET_CRITICAL_MS = 20_000L

        /** Blitz: think time in ms from which a decision is MINOR. */
        const val BLITZ_MINOR_MS = 15_000L

        /** Blitz: think time in ms from which a decision is SIGNIFICANT. */
        const val BLITZ_SIGNIFICANT_MS = 30_000L

        /** Blitz: think time in ms from which a decision is CRITICAL. */
        const val BLITZ_CRITICAL_MS = 60_000L

        /** Rapid: think time in ms from which a decision is MINOR. */
        const val RAPID_MINOR_MS = 30_000L

        /** Rapid: think time in ms from which a decision is SIGNIFICANT. */
        const val RAPID_SIGNIFICANT_MS = 60_000L

        /** Rapid: think time in ms from which a decision is CRITICAL. */
        const val RAPID_CRITICAL_MS = 120_000L

        /** Classical: think time in ms from which a decision is MINOR. */
        const val CLASSICAL_MINOR_MS = 60_000L

        /** Classical: think time in ms from which a decision is SIGNIFICANT. */
        const val CLASSICAL_SIGNIFICANT_MS = 180_000L

        /** Classical: think time in ms from which a decision is CRITICAL. */
        const val CLASSICAL_CRITICAL_MS = 300_000L

        private val THRESHOLDS =
            mapOf(
                TimeControl.BULLET to
                    TimeControlThresholds(
                        minorMs = BULLET_MINOR_MS,
                        significantMs = BULLET_SIGNIFICANT_MS,
                        criticalMs = BULLET_CRITICAL_MS,
                    ),
                TimeControl.BLITZ to
                    TimeControlThresholds(
                        minorMs = BLITZ_MINOR_MS,
                        significantMs = BLITZ_SIGNIFICANT_MS,
                        criticalMs = BLITZ_CRITICAL_MS,
                    ),
                TimeControl.RAPID to
                    TimeControlThresholds(
                        minorMs = RAPID_MINOR_MS,
                        significantMs = RAPID_SIGNIFICANT_MS,
                        criticalMs = RAPID_CRITICAL_MS,
                    ),
                TimeControl.CLASSICAL to
                    TimeControlThresholds(
                        minorMs = CLASSICAL_MINOR_MS,
                        significantMs = CLASSICAL_SIGNIFICANT_MS,
                        criticalMs = CLASSICAL_CRITICAL_MS,
                    ),
            )
    }
}
