package com.chessprobe.service

import com.chessprobe.domain.DecisionSeverity
import com.chessprobe.domain.TimeControl
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test
import org.junit.jupiter.params.ParameterizedTest
import org.junit.jupiter.params.provider.CsvSource

class DecisionTimingPolicyTest {
    private val policy = DecisionTimingPolicy()

    @ParameterizedTest
    @CsvSource(
        "0, NO_CONCERN",
        "4999, NO_CONCERN",
        "5000, MINOR",
        "9999, MINOR",
        "10000, SIGNIFICANT",
        "19999, SIGNIFICANT",
        "20000, CRITICAL",
        "45000, CRITICAL",
    )
    fun `classifies Bullet decision duration correctly`(
        durationMs: Long,
        expected: DecisionSeverity,
    ) {
        assertEquals(expected, policy.classify(TimeControl.BULLET, durationMs))
    }

    @ParameterizedTest
    @CsvSource(
        "0, NO_CONCERN",
        "14999, NO_CONCERN",
        "15000, MINOR",
        "29999, MINOR",
        "30000, SIGNIFICANT",
        "59999, SIGNIFICANT",
        "60000, CRITICAL",
        "120000, CRITICAL",
    )
    fun `classifies Blitz decision duration correctly`(
        durationMs: Long,
        expected: DecisionSeverity,
    ) {
        assertEquals(expected, policy.classify(TimeControl.BLITZ, durationMs))
    }

    @ParameterizedTest
    @CsvSource(
        "0, NO_CONCERN",
        "29999, NO_CONCERN",
        "30000, MINOR",
        "59999, MINOR",
        "60000, SIGNIFICANT",
        "119999, SIGNIFICANT",
        "120000, CRITICAL",
        "240000, CRITICAL",
    )
    fun `classifies Rapid decision duration correctly`(
        durationMs: Long,
        expected: DecisionSeverity,
    ) {
        assertEquals(expected, policy.classify(TimeControl.RAPID, durationMs))
    }

    @ParameterizedTest
    @CsvSource(
        "0, NO_CONCERN",
        "59999, NO_CONCERN",
        "60000, MINOR",
        "179999, MINOR",
        "180000, SIGNIFICANT",
        "299999, SIGNIFICANT",
        "300000, CRITICAL",
        "600000, CRITICAL",
    )
    fun `classifies Classical decision duration correctly`(
        durationMs: Long,
        expected: DecisionSeverity,
    ) {
        assertEquals(expected, policy.classify(TimeControl.CLASSICAL, durationMs))
    }

    @Test
    fun `classifies null or unsupported time control as UNKNOWN`() {
        assertEquals(DecisionSeverity.UNKNOWN, policy.classify(null, 30_000L))
        assertEquals(DecisionSeverity.UNKNOWN, policy.classify(null, 5_000L))
    }

    @Test
    fun `classifies negative duration as UNKNOWN`() {
        assertEquals(DecisionSeverity.UNKNOWN, policy.classify(TimeControl.BLITZ, -100L))
    }
}
