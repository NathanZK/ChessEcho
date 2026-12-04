package com.chessprobe.benchmark.retrieval

import com.chessprobe.config.PositionClusteringProperties
import com.chessprobe.config.StockfishProperties
import com.chessprobe.domain.clustering.TacticalResolutionStatus
import com.chessprobe.domain.continuation.TerminationReason
import com.chessprobe.repository.PositionRepository
import com.chessprobe.repository.clustering.PositionContinuationArtifactRepository
import com.chessprobe.service.StockfishExecutableResolver
import com.chessprobe.service.StockfishService
import com.chessprobe.service.clustering.DynamicContinuationCoordinator
import com.chessprobe.service.clustering.NominalSearchAbortedException
import com.chessprobe.similarity.DynamicTacticalScorer
import org.mockito.kotlin.mock
import org.springframework.transaction.PlatformTransactionManager
import org.springframework.transaction.support.TransactionTemplate
import java.io.File
import java.util.concurrent.Callable
import java.util.concurrent.ExecutionException
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicInteger

/**
 * The production engine paths the benchmark measures, on one pinned binary. Each search starts its own one-thread
 * Stockfish process, so results do not depend on how many run at once.
 */
class BenchmarkEngine(
    binaryPath: String,
) {
    val binary = File(binaryPath).absoluteFile.also { require(it.canExecute()) { "Stockfish binary $it is not executable" } }
    val sha256: String = StockfishExecutableResolver.computeFileSha256(binary)
    private val stockfish = StockfishService(StockfishProperties(path = binary.path))
    private val scorer = DynamicTacticalScorer()

    // Only resolveTacticalContinuation is used, which touches neither repositories nor transactions. The constructor
    // starts a background precompute worker that polls the (mocked) repositories, so it is shut down at once; the
    // search path does not depend on it.
    private val coordinator =
        DynamicContinuationCoordinator(
            artifactRepository = mock<PositionContinuationArtifactRepository>(),
            positionRepository = mock<PositionRepository>(),
            stockfishService = stockfish,
            properties = PositionClusteringProperties(),
            transactionTemplate = TransactionTemplate(mock<PlatformTransactionManager>()),
            stockfishPath = binary.path,
            engineDigestProvider = { sha256 },
        ).also { it.destroy() }

    /** The production continuation config hash: engine digest, UCI options, search limits and feature versions. */
    val continuationConfigHash: String get() = coordinator.defaultConfigHash

    /** `bench` node count and the engine's version line, recorded with every dataset and run. */
    val benchSignature: Pair<String, String> by lazy {
        val process = ProcessBuilder(binary.path, "bench").redirectErrorStream(true).start()
        val output = process.inputStream.bufferedReader().readText()
        check(process.waitFor() == 0) { "stockfish bench failed: $output" }
        val nodes = Regex("""Nodes searched\s*:\s*(\d+)""").find(output)?.groupValues?.get(1) ?: error("No bench signature in: $output")
        nodes to output.lineSequence().first { it.startsWith("Stockfish") }.trim()
    }

    private val retryCount = AtomicInteger()

    /**
     * Searches repeated after a time-out. Under parallel load the engine I/O occasionally stalls past its budget on
     * positions that finish in well under a second alone; a single-thread search is deterministic, so a repeat gives
     * the value the stalled search would have given. A time-out is never recorded as a result.
     */
    val timeoutRetries: Int get() = retryCount.get()

    /** Depth-16 MultiPV 1 line and tokens; a search that stops short of depth 16 (a time-out reads as depth 0) throws. */
    fun depth16(position: CorpusPosition): ReferenceLine {
        val result =
            retryOnTimeout(position.fen) {
                stockfish.analyzeFullPv("${position.fen} 0 1", REFERENCE_DEPTH, REFERENCE_TIMEOUT_MS).takeIf {
                    it.achievedDepth >=
                        REFERENCE_DEPTH
                }
            }
        check(result.moves.isNotEmpty()) { "Depth-16 search returned no line for ${position.fen}" }
        return ReferenceLine(position.id, result.achievedDepth, result.moves, scorer.extractDynamicTokens(position.fen, result.moves))
    }

    /**
     * Depth-10 terms exactly as production stores them: the continuation path with its default limits, tokens only
     * for a resolved line (`JpaPersonalDynamicCorpusProvider`). A time-out that persists, an engine error or an
     * operational failure throws.
     */
    fun depth10Terms(fen: String): Map<String, Double> {
        val engineFen = if (fen.trim().split(" ").size == 4) "$fen 0 1" else fen
        val continuation =
            retryOnTimeout(fen) {
                try {
                    coordinator
                        .resolveTacticalContinuation(engineFen, 10, DynamicContinuationCoordinator.defaultQuiescenceOptions())
                        .takeUnless { it.terminationReason == TerminationReason.TIMEOUT }
                } catch (aborted: NominalSearchAbortedException) {
                    // A nominal time-out is retried; any other abort fails the run.
                    if (aborted.terminationReason != TerminationReason.TIMEOUT) throw aborted
                    null
                }
            }
        return when (continuation.resolutionStatus) {
            TacticalResolutionStatus.RESOLVED_QUIET, TacticalResolutionStatus.RESOLVED_TERMINAL ->
                scorer.extractDynamicTokensFromResolved(engineFen, continuation.resolvedMoves.joinToString(" "))
            TacticalResolutionStatus.INCOMPLETE_LIMIT -> emptyMap()
            TacticalResolutionStatus.OPERATIONAL_FAILURE ->
                error("Continuation failed (${continuation.terminationReason}) for $fen")
        }
    }

    /** Runs [search] (null = timed out) up to [MAX_ATTEMPTS] times. */
    private fun <T : Any> retryOnTimeout(
        fen: String,
        search: () -> T?,
    ): T {
        repeat(MAX_ATTEMPTS) { attempt ->
            search()?.let { return it }
            if (attempt < MAX_ATTEMPTS - 1) retryCount.incrementAndGet()
        }
        error("Search timed out $MAX_ATTEMPTS times for $fen")
    }

    companion object {
        const val REFERENCE_DEPTH = 16
        const val REFERENCE_TIMEOUT_MS = 120_000L
        const val MAX_ATTEMPTS = 3
    }
}

/** Maps [items] in order on [threads] workers; the first failure fails the whole call. */
fun <T, R> parallelMap(
    items: List<T>,
    threads: Int,
    label: String,
    block: (T) -> R,
): List<R> {
    val pool = Executors.newFixedThreadPool(threads)
    val done = AtomicInteger()
    val step = maxOf(1, items.size / 20)
    try {
        val futures =
            items.map { item ->
                pool.submit(
                    Callable {
                        val result = block(item)
                        val count = done.incrementAndGet()
                        if (count % step == 0) println("$label: $count/${items.size}")
                        result
                    },
                )
            }
        return futures.map {
            try {
                it.get()
            } catch (e: ExecutionException) {
                throw IllegalStateException("$label failed: ${e.cause?.message}", e)
            }
        }
    } finally {
        pool.shutdownNow()
    }
}
