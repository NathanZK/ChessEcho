package com.chessecho.research

import com.fasterxml.jackson.databind.DeserializationFeature
import com.fasterxml.jackson.databind.SerializationFeature
import com.fasterxml.jackson.module.kotlin.jacksonObjectMapper
import com.fasterxml.jackson.module.kotlin.readValue
import java.io.File
import java.time.Instant
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import kotlin.random.Random

class Depth10MultiPvTimingPilotRunner(
    private val binaryPath: String = "/opt/homebrew/bin/stockfish",
    private val corpusFile: File = File("src/test/resources/research/corpus_a.json"),
    private val outputFile: File = File("src/test/resources/research/depth10_multipv3_timing_pilot_results.json"),
    private val workerCount: Int = 6,
) {
    private val mapper = jacksonObjectMapper()
        .enable(SerializationFeature.INDENT_OUTPUT)
        .configure(DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES, false)

    fun runPilot(): Depth10TimingPilotArtifact {
        val corpus: List<CorpusEntry> = mapper.readValue(corpusFile)

        // 1. Filter valid engine-supported positions and sample 50 stratified positions per §6.2.1
        val validCorpus = corpus.filter { Depth8CacheKeyGenerator.isSupportedByEngine(it.canonicalFen) }
        val early = validCorpus.filter { it.samplePly <= 12 }.sortedBy { it.canonicalFen }.shuffled(Random(42L)).take(15)
        val mid = validCorpus.filter { it.samplePly in 13..40 }.sortedBy { it.canonicalFen }.shuffled(Random(42L)).take(25)
        val late = validCorpus.filter { it.samplePly > 40 }.sortedBy { it.canonicalFen }.shuffled(Random(42L)).take(10)

        val pilotPositions = early + mid + late
        require(pilotPositions.size == 50) { "Pilot sample must be exactly 50 positions, got ${pilotPositions.size}" }

        // 2. Initialize 6 persistent workers for Depth 10 MultiPV 3
        val workers = (1..workerCount).map {
            Depth8EngineWorker(
                binaryPath = binaryPath,
                configuredMultiPv = 3,
                nominalDepth = 10,
            )
        }

        try {
            // 3. Per-worker warm-up: exactly 6 untimed dummy positions dispatched across the 6 workers (§6.2.2)
            val warmupPositions = validCorpus.take(workerCount)
            for (i in 0 until workerCount) {
                workers[i].evaluate(warmupPositions[i].canonicalFen)
            }

            // 4. Calibrated parallel execution of 50 positions across 6 workers (§6.2.3)
            val pool = Executors.newFixedThreadPool(workerCount)
            val positionLatencies = mutableListOf<Double>()
            val tasksCompletedPerWorker = (1..workerCount).associate { "w$it" to 0 }.toMutableMap()
            val busyTimeMsPerWorker = (1..workerCount).associate { "w$it" to 0.0 }.toMutableMap()

            val wallClockStart = System.nanoTime()

            val chunked = pilotPositions.chunked(workerCount)
            for (chunk in chunked) {
                val futures = chunk.mapIndexed { idx, entry ->
                    val workerIndex = idx % workerCount
                    val workerId = "w${workerIndex + 1}"
                    val worker = workers[workerIndex]
                    pool.submit {
                        val t0 = System.nanoTime()
                        worker.evaluate(entry.canonicalFen)
                        val elapsedMs = (System.nanoTime() - t0) / 1_000_000.0
                        synchronized(positionLatencies) {
                            positionLatencies.add(elapsedMs)
                            tasksCompletedPerWorker[workerId] = (tasksCompletedPerWorker[workerId] ?: 0) + 1
                            busyTimeMsPerWorker[workerId] = (busyTimeMsPerWorker[workerId] ?: 0.0) + elapsedMs
                        }
                    }
                }
                for (f in futures) {
                    f.get()
                }
            }

            val wallClockEnd = System.nanoTime()
            pool.shutdown()
            pool.awaitTermination(60, TimeUnit.SECONDS)

            val wallClockSeconds = (wallClockEnd - wallClockStart) / 1_000_000_000.0
            val wallClockMs = wallClockSeconds * 1000.0

            // 5. Worker Diagnostics & Latency Distributions
            val idleTimeMsPerWorker = mutableMapOf<String, Double>()
            val meanLatencyMsPerWorker = mutableMapOf<String, Double>()

            for (i in 1..workerCount) {
                val workerId = "w$i"
                val busyMs = busyTimeMsPerWorker[workerId] ?: 0.0
                val idleMs = maxOf(0.0, wallClockMs - busyMs)
                val taskCount = tasksCompletedPerWorker[workerId] ?: 0
                idleTimeMsPerWorker[workerId] = idleMs
                meanLatencyMsPerWorker[workerId] = if (taskCount > 0) busyMs / taskCount else 0.0
            }

            val sortedLatencies = positionLatencies.sorted()
            val minMs = sortedLatencies.first()
            val maxMs = sortedLatencies.last()
            val meanMs = sortedLatencies.average()
            val medianMs = sortedLatencies[sortedLatencies.size / 2]
            val p90Index = (0.90 * sortedLatencies.size).toInt().coerceAtMost(sortedLatencies.size - 1)
            val p90Ms = sortedLatencies[p90Index]

            val projectedBatchMinutes = (200.0 * wallClockSeconds) / 60.0

            // 6. Feasibility Gate Resolution (§6.3)
            fun evalStatus(v: Double, pass: Double, cond: Double): String = when {
                v <= pass -> "PASS"
                v <= cond -> "CONDITIONAL"
                else -> "FAIL"
            }

            val sWall = evalStatus(wallClockSeconds, 6.0, 18.0)
            val sP90 = evalStatus(p90Ms, 300.0, 600.0)
            val sMean = evalStatus(meanMs, 120.0, 250.0)
            val statusPriority = mapOf("PASS" to 1, "CONDITIONAL" to 2, "FAIL" to 3)
            val gateStatus = listOf(sWall, sP90, sMean).maxByOrNull { statusPriority[it] ?: 0 } ?: "FAIL"

            val artifact = Depth10TimingPilotArtifact(
                metadata = PilotMetadata(
                    generatedAt = Instant.now().toString(),
                    sampleCount = pilotPositions.size,
                    workerCount = workerCount,
                    stockfishVersion = "Stockfish 19",
                    stockfishBinarySha256 = Depth8CacheKeyGenerator.DEFAULT_STOCKFISH_SHA256,
                    status = gateStatus,
                ),
                feasibilitySummary = Depth10PilotFeasibilitySummary(
                    measuredWallClockSeconds = wallClockSeconds,
                    projectedBatchMinutes = projectedBatchMinutes,
                    meanLatencyMs = meanMs,
                    p90LatencyMs = p90Ms,
                    gateStatus = gateStatus,
                ),
                workerDiagnostics = Depth10WorkerDiagnostics(
                    tasksCompletedPerWorker = tasksCompletedPerWorker,
                    busyTimeMsPerWorker = busyTimeMsPerWorker,
                    idleTimeMsPerWorker = idleTimeMsPerWorker,
                    meanLatencyMsPerWorker = meanLatencyMsPerWorker,
                ),
                latencyDistribution = Depth10LatencyDistribution(
                    minMs = minMs,
                    medianMs = medianMs,
                    meanMs = meanMs,
                    p90Ms = p90Ms,
                    maxMs = maxMs,
                ),
            )

            // 7. Atomic persistence
            outputFile.parentFile?.mkdirs()
            mapper.writeValue(outputFile, artifact)

            return artifact
        } finally {
            workers.forEach { it.close() }
        }
    }
}
