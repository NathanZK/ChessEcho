package com.chessprobe.service

import com.chessprobe.dto.ProgressTrend
import org.junit.jupiter.api.Test
import org.junit.jupiter.params.ParameterizedTest
import org.junit.jupiter.params.provider.CsvSource
import kotlin.test.assertEquals

class ProgressSummaryRulesTest {
    @ParameterizedTest
    @CsvSource(
        value = [
            "-50, 4, 5, INSUFFICIENT_DATA",
            "-50, 5, 4, INSUFFICIENT_DATA",
            "none, 5, 5, INSUFFICIENT_DATA",
            "-50, 5, 5, IMPROVING",
            "-10, 5, 5, STEADY",
            "10, 5, 5, STEADY",
            "10.000000000000014, 5, 5, STEADY",
            "-10.1, 5, 5, IMPROVING",
            "10.1, 5, 5, WORSE",
        ],
        nullValues = ["none"],
    )
    fun `trend boundaries`(
        change: Double?,
        before: Int,
        after: Int,
        expected: ProgressTrend,
    ) {
        assertEquals(expected, progressTrend(change, before, after))
    }

    @Test
    fun `changes that differ only by float noise tie`() {
        assertEquals(changeMagnitude(10.000000000000014), changeMagnitude(-10.0))
    }

    @ParameterizedTest
    @CsvSource(value = ["0, 5", "none, 5", "5, none"], nullValues = ["none"])
    fun `no change without two rates or from a zero rate`(
        before: Double?,
        now: Double?,
    ) {
        assertEquals(null, relativeChange(before, now))
    }
}
