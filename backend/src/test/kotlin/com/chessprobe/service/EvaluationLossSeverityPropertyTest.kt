package com.chessprobe.service

import com.chessprobe.domain.EvaluationLossSeverity
import net.jqwik.api.ForAll
import net.jqwik.api.Property
import net.jqwik.api.constraints.DoubleRange
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue

class EvaluationLossSeverityPropertyTest {
    @Property(tries = 200)
    fun `a finite non-negative loss is classified by its lower bound`(
        @ForAll @DoubleRange(min = 0.0, max = 20.0) loss: Double,
    ) {
        val expected =
            when {
                loss >= EvaluationLossPolicy.THRESHOLD_BLUNDER -> EvaluationLossSeverity.BLUNDER
                loss >= EvaluationLossPolicy.THRESHOLD_MISTAKE -> EvaluationLossSeverity.MISTAKE
                loss >= EvaluationLossPolicy.THRESHOLD_INACCURACY -> EvaluationLossSeverity.INACCURACY
                else -> EvaluationLossSeverity.NO_CONCERN
            }
        assertEquals(expected, EvaluationLossPolicy.classify(loss))
    }

    @Property(tries = 200)
    fun `a larger loss is never a lower band`(
        @ForAll @DoubleRange(min = 0.0, max = 20.0) a: Double,
        @ForAll @DoubleRange(min = 0.0, max = 20.0) b: Double,
    ) {
        val (low, high) = if (a <= b) a to b else b to a
        assertTrue(EvaluationLossPolicy.classify(low) <= EvaluationLossPolicy.classify(high))
    }

    @Property(tries = 100)
    fun `a negative loss is UNEVALUATED`(
        @ForAll @DoubleRange(min = -20.0, max = -0.01) loss: Double,
    ) {
        assertEquals(EvaluationLossSeverity.UNEVALUATED, EvaluationLossPolicy.classify(loss))
    }
}
