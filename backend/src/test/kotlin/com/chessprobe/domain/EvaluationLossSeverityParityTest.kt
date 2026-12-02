package com.chessprobe.domain

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test
import java.io.File

/**
 * Backend side of the frontend parity test (`frontend/src/__tests__/severityParity.test.ts`): reads the enum and
 * the `THRESHOLD_*` constants from source the same way, so a shape that test cannot parse fails here first.
 */
class EvaluationLossSeverityParityTest {
    private val main = File("src/main/kotlin/com/chessprobe")

    @Test
    fun `source lists the five entries as a plain comma-separated body`() {
        val source = File(main, "domain/EvaluationLossSeverity.kt").readText()
        val body = Regex("""enum class EvaluationLossSeverity\s*\{([^}]*)\}""").find(source)!!.groupValues[1]

        assertEquals(
            listOf("NO_CONCERN", "INACCURACY", "MISTAKE", "BLUNDER", "UNEVALUATED"),
            body.split(',').map { it.trim() }.filter { it.isNotEmpty() },
        )
    }

    @Test
    fun `source defines the cut-offs as decimal literals`() {
        val source = File(main, "service/EvaluationLossPolicy.kt").readText()

        fun bound(name: String) = Regex("""const val $name\s*=\s*([0-9.]+)""").find(source)!!.groupValues[1].toDouble()

        assertEquals(0.30, bound("THRESHOLD_INACCURACY"))
        assertEquals(0.80, bound("THRESHOLD_MISTAKE"))
        assertEquals(1.50, bound("THRESHOLD_BLUNDER"))
    }
}
