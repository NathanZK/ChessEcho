package com.chessecho.research

import com.fasterxml.jackson.databind.DeserializationFeature
import com.fasterxml.jackson.databind.SerializationFeature
import com.fasterxml.jackson.module.kotlin.jacksonObjectMapper
import com.fasterxml.jackson.module.kotlin.readValue
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.io.File

class Depth10MultiPvTimingPilotTest {

    private val binaryPath = "/opt/homebrew/bin/stockfish"
    private val outputFile = File("src/test/resources/research/depth10_multipv3_timing_pilot_results.json")
    private val mapper = jacksonObjectMapper()
        .enable(SerializationFeature.INDENT_OUTPUT)
        .configure(DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES, false)

    @Test
    fun `test execute 50-position calibrated timing pilot and verify feasibility gate`() {
        if (!File(binaryPath).exists()) {
            println("Skipping timing pilot: $binaryPath not found")
            return
        }

        val runner = Depth10MultiPvTimingPilotRunner(
            binaryPath = binaryPath,
            outputFile = outputFile
        )
        val artifact = runner.runPilot()

        assertNotNull(artifact)
        assertEquals(50, artifact.metadata.sampleCount)
        assertEquals(6, artifact.metadata.workerCount)
        assertEquals("Stockfish 19", artifact.metadata.stockfishVersion)

        // Verify artifact file exists and matches schema round-trip
        assertTrue(outputFile.exists(), "Artifact file must exist on disk")
        val deserialized: Depth10TimingPilotArtifact = mapper.readValue(outputFile)
        assertEquals(artifact.metadata.status, deserialized.metadata.status)
        assertEquals(artifact.feasibilitySummary.gateStatus, deserialized.feasibilitySummary.gateStatus)

        // Verify worker diagnostics
        assertEquals(6, artifact.workerDiagnostics.tasksCompletedPerWorker.size)
        val totalTasks = artifact.workerDiagnostics.tasksCompletedPerWorker.values.sum()
        assertEquals(50, totalTasks, "Total tasks executed must equal exactly 50")

        // Assert non-negative worker idle times
        for (entry in artifact.workerDiagnostics.idleTimeMsPerWorker.entries) {
            val workerId = entry.key
            val idleTimeMs = entry.value
            assertTrue(
                idleTimeMs >= 0.0,
                "Worker $workerId idle time ($idleTimeMs ms) must be non-negative"
            )
        }

        // Verify gate status resolution (PASS <= 6.0s / CONDITIONAL / FAIL)
        val gate = artifact.feasibilitySummary.gateStatus
        assertTrue(
            gate in listOf("PASS", "CONDITIONAL", "FAIL"),
            "Gate status must be PASS, CONDITIONAL, or FAIL, got $gate"
        )

        println("=== Depth-10 MultiPV 3 Timing Pilot Results ===")
        println("Measured Wall Clock: ${artifact.feasibilitySummary.measuredWallClockSeconds} s")
        println("Projected Batch: ${artifact.feasibilitySummary.projectedBatchMinutes} min")
        println("Mean Latency: ${artifact.feasibilitySummary.meanLatencyMs} ms")
        println("P90 Latency: ${artifact.feasibilitySummary.p90LatencyMs} ms")
        println("Gate Status: ${artifact.feasibilitySummary.gateStatus}")
        println("Tasks per worker: ${artifact.workerDiagnostics.tasksCompletedPerWorker}")
        println("Busy times: ${artifact.workerDiagnostics.busyTimeMsPerWorker}")
        println("Idle times: ${artifact.workerDiagnostics.idleTimeMsPerWorker}")
    }
}
