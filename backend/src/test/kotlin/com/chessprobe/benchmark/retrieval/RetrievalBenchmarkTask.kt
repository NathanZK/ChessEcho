package com.chessprobe.benchmark.retrieval

import com.chessprobe.service.clustering.DynamicContinuationCoordinator
import com.github.bhlangonijr.chesslib.Board
import org.junit.jupiter.api.Tag
import org.junit.jupiter.api.Test
import java.io.File
import java.time.Duration
import java.time.Instant
import kotlin.random.Random

/**
 * Entry point of `./gradlew retrievalBenchmark` (#823); never part of `./gradlew test`. Configured by environment:
 * `RB_TASK` (`build-dataset` | `benchmark`), `RB_CORPUS` (`main` | `second`), `RB_SIZE` (`trial` | `full`),
 * `RB_STOCKFISH` (engine binary), `RB_DATASET_DIR`, `RB_OUT_DIR`, and for a build `RB_PGN` (a stream of the
 * decompressed monthly file, read only as far as needed) and `RB_MONTH` (`YYYY-MM`).
 */
@Tag("retrieval-benchmark")
class RetrievalBenchmarkTask {
    private fun env(
        name: String,
        default: String? = null,
    ): String = System.getenv(name)?.takeIf { it.isNotBlank() } ?: default ?: error("$name is required")

    private val corpus = env("RB_CORPUS", "main").also { require(it in setOf("main", "second")) { "RB_CORPUS: $it" } }
    private val trial = env("RB_SIZE", "trial").also { require(it in setOf("trial", "full")) { "RB_SIZE: $it" } } == "trial"
    private val datasetDir = File(env("RB_DATASET_DIR", COMMITTED_DIR))
    private val outDir = File(env("RB_OUT_DIR", "build/retrieval-benchmark"))

    // One core is left for the JVM: with every core searching, the engine I/O stalls into time-outs.
    private val threads = env("RB_THREADS", maxOf(1, Runtime.getRuntime().availableProcessors() - 1).toString()).toInt()

    @Test
    fun run() {
        outDir.mkdirs()
        val engine = BenchmarkEngine(env("RB_STOCKFISH"))
        when (val task = env("RB_TASK")) {
            "build-dataset" -> buildDataset(engine)
            "benchmark" -> benchmark(engine)
            else -> error("RB_TASK must be build-dataset or benchmark, was $task")
        }
    }

    private fun buildDataset(engine: BenchmarkEngine) {
        val started = Instant.now()
        val month = env("RB_MONTH").also { require(Regex("""\d{4}-\d{2}""").matches(it)) { "RB_MONTH: $it" } }
        val target =
            if (trial) {
                TRIAL_SIZE
            } else if (corpus == "main") {
                MAIN_SIZE
            } else {
                SECOND_SIZE
            }
        val seed = if (corpus == "main") MAIN_SEED else SECOND_SEED
        val exclude =
            if (corpus == "second") {
                val mainDir = File(datasetDir, "main").also { BenchmarkDataset.verify(it) }
                BenchmarkDataset.readJsonlGz<CorpusPosition>(File(mainDir, BenchmarkDataset.POSITIONS)).map { it.fen }.toSet()
            } else {
                emptySet()
            }

        val pool = File(env("RB_PGN")).inputStream().use { LichessCorpusSampler.collectPool(it, TAKE_EVERY, POOL_FACTOR * target, exclude) }
        val selected = LichessCorpusSampler.balance(pool.positions, target, seed)
        // A stream cut short (network, truncated file) would leave a pool the recorded rule did not produce.
        check(pool.positions.size >= POOL_FACTOR * target) {
            "Stream ended with ${pool.positions.size} of ${POOL_FACTOR * target} pooled positions"
        }
        check(selected.size >= target * 9 / 10) { "Only ${selected.size} of $target positions after balancing" }
        val positions = selected.map { CorpusPosition.of(it.fen) }
        val depth16Started = Instant.now()
        val depth16 = parallelMap(positions, threads, "Depth-16") { engine.depth16(it) }
        val depth16Time = Duration.between(depth16Started, Instant.now())
        val queryPositions = positions.shuffled(Random(seed)).take(if (trial) TRIAL_QUERIES else QUERIES)
        val queries = QuerySet(seed, queryPositions.map { it.id }, queryPositions.map { it.fen })
        val info = datasetInfo(month, target, seed, pool, selected, queries, engine, depth16Time, started)
        val manifest = BenchmarkDataset.write(File(outDir, corpus), positions, depth16, queries, engine.sha256, info)
        File(outDir, "summary.md").writeText(
            "# Retrieval benchmark dataset: $corpus (${info["size"]})\n\n" +
                "Commit `$corpus/` under `backend/$COMMITTED_DIR/` after review.\n\n```json\n" +
                BenchmarkDataset.mapper.writeValueAsString(manifest) + "\n```\n",
        )
    }

    @Suppress("LongParameterList") // shortcut: one record of how the set was built; a holder type would only rename these
    private fun datasetInfo(
        month: String,
        target: Int,
        seed: Long,
        pool: SamplePool,
        selected: List<SampledPosition>,
        queries: QuerySet,
        engine: BenchmarkEngine,
        depth16Time: Duration,
        started: Instant,
    ): Map<String, Any?> =
        mapOf(
            "corpus" to corpus,
            "size" to if (trial) "trial" else "full",
            "month" to month,
            "source" to "https://database.lichess.org/standard/lichess_db_standard_rated_$month.pgn.zst (CC0), first part only",
            "samplingRule" to SAMPLING_RULE,
            "target" to target,
            "positions" to selected.size,
            "seed" to seed,
            "takeEvery" to TAKE_EVERY,
            "poolTarget" to POOL_FACTOR * target,
            "gamesRead" to pool.gamesRead,
            "qualifyingGames" to pool.qualifyingGames,
            "gamesTaken" to pool.gamesTaken,
            "decompressedBytesRead" to pool.decompressedBytesRead,
            "poolSize" to pool.positions.size,
            "duplicatesMerged" to pool.duplicatesMerged,
            "unparseableGames" to pool.parseFailures,
            "droppedAsInMainCorpus" to pool.excludedCount,
            "sides" to selected.groupingBy { it.side }.eachCount().toSortedMap(),
            "phases" to selected.groupingBy { it.phase.name }.eachCount().toSortedMap(),
            "largestEcoFamilies" to
                selected
                    .groupingBy { it.ecoFamily }
                    .eachCount()
                    .entries
                    .sortedByDescending { it.value }
                    .take(
                        5,
                    ).associate { it.toPair() },
            "queries" to queries.ids.size,
            "engineVersion" to engine.benchSignature.second,
            "engineBench" to engine.benchSignature.first,
            "timeoutRetries" to engine.timeoutRetries,
            "depth16Seconds" to depth16Time.seconds,
            "workers" to threads,
            "secondsPerDepth16Search" to depth16Time.toMillis() / 1000.0 / selected.size * threads,
            "totalSeconds" to Duration.between(started, Instant.now()).seconds,
            // Code provenance that outlives the branch commit: the sampler and rule sources, and the libraries
            // whose behaviour they rely on (Kotlin's Random(seed), chesslib's SAN parser).
            "samplerSourceSha256" to BenchmarkDataset.sha256(File(SOURCE_DIR, "LichessCorpusSampler.kt")),
            "taskSourceSha256" to BenchmarkDataset.sha256(File(SOURCE_DIR, "RetrievalBenchmarkTask.kt")),
            "kotlinVersion" to KotlinVersion.CURRENT.toString(),
            "chesslib" to File(Board::class.java.protectionDomain.codeSource.location.path).name,
            "runner" to runner(),
        )

    private fun benchmark(engine: BenchmarkEngine) {
        val started = Instant.now()
        val dataset = BenchmarkDataset.load(File(datasetDir, corpus), engine.sha256)
        // The universal binary picks its instruction set at run time; a different search shows in bench. Checked
        // before an hour of engine work, not after.
        val recordedBench = dataset.manifest.info["engineBench"]
        check(recordedBench == engine.benchSignature.first) {
            "Engine bench ${engine.benchSignature.first} differs from the recorded $recordedBench"
        }
        val queryIds = if (trial) dataset.queries.ids.take(TRIAL_QUERIES) else dataset.queries.ids
        val systemTerms =
            dataset.positions
                .map { it.id }
                .zip(depth10(engine, "Depth-10 corpus", dataset.positions.map { it.fen }))
                .toMap()
        val report =
            RetrievalEvaluation.evaluateCorpus(
                positions = dataset.positions,
                systemTerms = systemTerms,
                referenceTerms = dataset.depth16.associate { it.id to it.tokens },
                queryIds = queryIds,
            )
        val motif = motifs(engine)
        val config = benchmarkConfig(dataset, engine, started)
        val queryTokens =
            queryIds.map { id ->
                mapOf(
                    "id" to id,
                    "fen" to dataset.positions.first { it.id == id }.fen,
                    "depth10" to systemTerms.getValue(id),
                    "depth16" to dataset.depth16.first { it.id == id }.tokens,
                )
            }
        writeBenchmark(report, motif, config, queryTokens)
    }

    private fun benchmarkConfig(
        dataset: LoadedDataset,
        engine: BenchmarkEngine,
        started: Instant,
    ): Map<String, Any?> =
        mapOf(
            "corpus" to corpus,
            "size" to if (trial) "trial" else "full",
            "datasetManifest" to dataset.manifest,
            "engineSha256" to engine.sha256,
            "engineBench" to engine.benchSignature.first,
            "engineVersion" to engine.benchSignature.second,
            "continuationConfigHash" to engine.continuationConfigHash,
            "quiescenceOptions" to DynamicContinuationCoordinator.defaultQuiescenceOptions(),
            "timeoutRetries" to engine.timeoutRetries,
            "workers" to threads,
            "systemUnderTest" to "depth-10 MultiPV 1 continuation (DynamicContinuationCoordinator defaults) -> DynamicInvertedIndex",
            "reference" to "exhaustive BM25 over Depth-16 MultiPV 1 tokens, same side to move, query excluded",
            "motifFen" to "canonical rootFen + ' 0 1', whole pool ranked (no side filter, as #607)",
            "seconds" to Duration.between(started, Instant.now()).seconds,
            "runner" to runner(),
        )

    private fun writeBenchmark(
        report: CorpusReport,
        motif: MotifReport,
        config: Map<String, Any?>,
        queryTokens: List<Map<String, Any?>>,
    ) {
        BenchmarkDataset.mapper.writeValue(
            File(outDir, "summary.json"),
            mapOf(
                "config" to config,
                "corpus" to report.copy(perQuery = emptyList()),
                "motif" to motif,
            ),
        )
        File(outDir, "per-query.jsonl").writeText(
            report.perQuery.joinToString("") {
                BenchmarkDataset.lineMapper.writeValueAsString(it) +
                    "\n"
            },
        )
        File(outDir, "query-tokens.jsonl").writeText(
            queryTokens.joinToString("") {
                BenchmarkDataset.lineMapper.writeValueAsString(it) +
                    "\n"
            },
        )
        File(outDir, "summary.md").writeText(BenchmarkSummary.markdown(corpus, report, motif, config))
    }

    private fun motifs(engine: BenchmarkEngine): MotifReport {
        val pools = MotifPools.load(File(COMMITTED_DIR, "motif"))
        val fens =
            pools.queries
                .flatMap { q ->
                    listOf(q.fen) + q.candidates.map { it.fen }
                }.map(RetrievalEvaluation::motifSearchFen)
                .distinct()
        return RetrievalEvaluation.evaluateMotifs(pools, fens.zip(depth10(engine, "Depth-10 motifs", fens)).toMap())
    }

    private fun depth10(
        engine: BenchmarkEngine,
        label: String,
        fens: List<String>,
    ) = parallelMap(fens, threads, label) { engine.depth10Terms(it) }

    private fun runner() =
        mapOf(
            "os" to "${System.getProperty("os.name")} ${System.getProperty("os.version")} ${System.getProperty("os.arch")}",
            "cpus" to Runtime.getRuntime().availableProcessors(),
            "java" to System.getProperty("java.version"),
            "maxHeapMb" to Runtime.getRuntime().maxMemory() / (1024 * 1024),
            "githubRunId" to System.getenv("GITHUB_RUN_ID"),
            "githubSha" to System.getenv("GITHUB_SHA"),
            "runnerName" to System.getenv("RUNNER_NAME"),
        )

    private companion object {
        const val COMMITTED_DIR = "src/test/resources/retrieval-benchmark"
        const val SOURCE_DIR = "src/test/kotlin/com/chessprobe/benchmark/retrieval"
        const val MAIN_SIZE = 10_000
        const val SECOND_SIZE = 5_000
        const val TRIAL_SIZE = 100
        const val QUERIES = 250
        const val TRIAL_QUERIES = 20
        const val MAIN_SEED = 823L
        const val SECOND_SEED = 824L
        const val TAKE_EVERY = 7
        const val POOL_FACTOR = 3
        const val SAMPLING_RULE =
            "Stream the month from its start. A game qualifies when its Event starts with 'Rated Blitz' or 'Rated Rapid', " +
                "both Elos are 1200-2000 and it starts from the initial position. Take every 7th qualifying game. In the i-th " +
                "taken game sample the position before plies at least 9 apart, starting at ply 1 (i even) or 2 (i odd). " +
                "Canonical FEN = first four fields, en passant kept only when capturable; equal FENs are merged (second corpus: " +
                "FENs in the main corpus are dropped). Stop once 3x the target unique FENs are pooled. Shuffle the pool with " +
                "Random(seed) and select as CorpusBuilder.assembleCorpusA (#721): side 50/50 (+25), phase 22.5/59/18.5% " +
                "(+100/+150/+100), ECO family <= 14%, then top up with side +50 and family <= 15%. Queries: the first N of " +
                "the corpus shuffled with Random(seed)."
    }
}
