package com.chessprobe.service

import com.chessprobe.config.StockfishProperties
import com.chessprobe.domain.continuation.ContinuationResult
import com.chessprobe.domain.continuation.PrincipalVariation
import com.chessprobe.domain.continuation.SearchStatus
import com.chessprobe.domain.continuation.TerminationReason
import com.chessprobe.service.similarity.FenPositionValidator
import com.github.bhlangonijr.chesslib.Board
import com.github.bhlangonijr.chesslib.Piece
import com.github.bhlangonijr.chesslib.PieceType
import com.github.bhlangonijr.chesslib.move.Move
import com.github.bhlangonijr.chesslib.move.MoveList
import org.slf4j.LoggerFactory
import org.springframework.stereotype.Service
import java.io.BufferedReader
import java.io.File
import java.io.IOException
import java.io.InputStreamReader
import java.io.OutputStreamWriter
import java.util.concurrent.ExecutionException
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException

/**
 * A UCI engine score; normally exactly one field is set. The perspective depends on the producing call (see the
 * function KDoc): raw engine output is relative to the side to move in the searched position.
 *
 * @property cp centipawns; positive favours the perspective side.
 * @property mate moves to mate; positive means the perspective side mates, negative that it gets mated.
 */
data class EvalScore(
    val cp: Int?,
    val mate: Int?,
)

/**
 * Best move and score from one fixed-depth search.
 *
 * @property bestMove SAN from [StockfishService.analyze]; raw UCI from [StockfishService.evaluateSingleMove];
 *   empty when the engine gave no move.
 * @property score normalized to the player to move in the base FEN (see the producing function).
 */
data class PositionAnalysis(
    val bestMove: String,
    val score: EvalScore,
)

/**
 * One MultiPV line from [StockfishService.analyzeMultiPv].
 *
 * @property move first move of the line, in SAN.
 * @property score relative to the side to move in the analysed FEN.
 */
data class EngineCandidate(
    val move: String,
    val score: EvalScore,
)

/**
 * Limits for [StockfishService.resolveForcingPvContinuation]; defaults keep one call well under a second.
 *
 * @property maxDepth engine search depth, in plies.
 * @property maxNodes engine node budget for the search.
 * @property timeoutMs wall-clock limit for the whole engine call, in milliseconds.
 * @property maxPlies most forcing PV moves replayed before stopping with `PLY_LIMIT`.
 */
data class QuiescenceOptions(
    val maxDepth: Int = 8,
    val maxNodes: Long = 5000L,
    val timeoutMs: Long = 250L,
    val maxPlies: Int = 10,
)

/**
 * Forcing line resolved from a position by [StockfishService.resolveForcingPvContinuation].
 *
 * @property originalFen the position searched.
 * @property terminalFen position after the replayed moves; equals [originalFen] when none were applied.
 * @property moves replayed moves in UCI.
 * @property sanMoves the same moves in SAN.
 * @property score root search score negated, i.e. from the perspective of the side not to move in [originalFen];
 *   `null` when the engine reported none or the search failed.
 * @property pliesResolved number of moves replayed (`moves.size`).
 * @property isTerminal true when the line (or the root) ends in checkmate, stalemate or a draw.
 * @property terminationReason why replay stopped.
 */
data class PvContinuationResult(
    val originalFen: String,
    val terminalFen: String,
    val moves: List<String>,
    val sanMoves: List<String>,
    val score: EvalScore?,
    val pliesResolved: Int,
    val isTerminal: Boolean,
    val terminationReason: TerminationReason,
)

/**
 * Per-search limits for [StockfishService.batchResolveContinuations].
 *
 * @property depth search depth, in plies.
 * @property multiPv number of principal variations requested per position.
 * @property watchdogTimeoutMs time allowed for each search before `stop` is sent, in milliseconds.
 * @property drainTimeoutMs time allowed after `stop` for the engine to finish; beyond it the search is FAILED
 *   and the process killed.
 */
data class DynamicAnalysisOptions(
    val depth: Int = 8,
    val multiPv: Int = 1,
    val watchdogTimeoutMs: Long = 500L,
    val drainTimeoutMs: Long = 200L,
)

/**
 * Outcome of one [StockfishService.batchResolveContinuations] call.
 *
 * @property queryResult search result for the query position (or the supplied known result).
 * @property candidateResults results by candidate id, only for candidates actually searched.
 * @property fallbackReason `null` on success; `ENGINE_UNRESPONSIVE` (engine could not start or failed again after
 *   one restart) or `QUERY_ANALYSIS_FAILED` (query search did not complete while the engine was alive).
 * @property shortlistedCount number of candidates passed in.
 * @property engineAttemptedCount candidates a search was started for.
 * @property engineCompletedCount candidates whose search reached `bestmove` in time.
 */
data class BatchContinuationResult(
    val queryResult: ContinuationResult,
    val candidateResults: Map<java.util.UUID, ContinuationResult>,
    val fallbackReason: String? = null,
    val shortlistedCount: Int,
    val engineAttemptedCount: Int,
    val engineCompletedCount: Int,
)

/**
 * Runs Stockfish as a UCI subprocess for every engine query in the app. Most calls start a fresh process and
 * always terminate it; all calls block the caller until the engine answers or its timeout fires.
 *
 * [properties] supplies the binary path and the `require-mock` guard; with `require-mock` on, launching anything but
 * a mock/test-double path throws [IllegalStateException]. [processStarter] launches the engine from a command line
 * (test seam).
 */
@Service
class StockfishService(
    val properties: StockfishProperties = StockfishProperties(),
    val processStarter: (List<String>) -> Process = { ProcessBuilder(it).start() },
    private val binaryDigestProvider: (() -> String)? = null,
    private val engineResponseTimeoutMs: Long = DEFAULT_ENGINE_RESPONSE_TIMEOUT_MS,
) {
    private val logger = LoggerFactory.getLogger(StockfishService::class.java)
    private val fenValidator = FenPositionValidator()

    /**
     * Validates [fen] and returns chesslib's re-serialization of it. Every engine command that embeds a
     * position uses this value, never the caller's raw string, so a FEN cannot carry extra UCI commands (#862).
     * Entry points call it before starting an engine process; an invalid FEN throws [IllegalArgumentException].
     */
    private fun toEngineFen(fen: String): String = Board().apply { loadFromFen(fenValidator.validateOrthodoxFen(fen)) }.fen

    /** Configured engine command (`properties.path`), possibly a bare name looked up on `PATH`. */
    val stockfishPath: String get() = properties.path

    /** Absolute path of the resolved engine binary, or [stockfishPath] when it cannot be resolved. */
    val resolvedExecutablePath: String
        get() = resolveExecutable()?.absolutePath ?: stockfishPath

    /** The engine binary resolved per [StockfishExecutableResolver.resolveExecutableFile]; `null` if not found. */
    fun resolveExecutable(): File? = resolveExecutableFile(stockfishPath)

    /**
     * Identity of the engine build, used to tag stored analyses: the injected digest if any, else the configured
     * `chess.stockfish.build-id`, else the SHA-256 of the resolved binary, else [computeFallbackDigest] of the configured path. Reads the whole binary on each call.
     */
    fun getEngineBinaryHash(): String =
        binaryDigestProvider?.invoke()
            ?: properties.buildId.takeIf { it.isNotBlank() }?.let { "build:$it" }
            ?: resolveExecutable()?.let { computeFileSha256(it) }
            ?: computeFallbackDigest(stockfishPath)

    private val engineExecutor =
        Executors.newCachedThreadPool { runnable ->
            Thread(runnable).apply { isDaemon = true }
        }

    private fun startProcess(): Process {
        val path = properties.path
        if (properties.requireMock) {
            val isMock = path.contains("mock") || path.contains("test-double")
            if (!isMock || path == "stockfish") {
                throw IllegalStateException(
                    "Launching real Stockfish process is forbidden when chess.stockfish.require-mock=true. " +
                        "Configured path was: '$path'. Please configure a deterministic test double.",
                )
            }
        }
        return processStarter(listOf(path))
    }

    /**
     * Executes engine MultiPV analysis for a given FEN position to determine the top-N engine candidate moves.
     *
     * @param fen The baseline FEN position
     * @param depth The depth to run Stockfish to
     * @param multiPv The number of top principal variation lines to search
     * @return List of [EngineCandidate] containing SAN move and normalized evaluation score
     */
    fun analyzeMultiPv(
        fen: String,
        depth: Int,
        multiPv: Int,
    ): List<EngineCandidate> {
        val safeFen = toEngineFen(fen)
        val process = startProcess()
        val reader = BufferedReader(InputStreamReader(process.inputStream))
        val writer = OutputStreamWriter(process.outputStream)

        fun sendCommand(cmd: String) {
            writer.write("$cmd\n")
            writer.flush()
        }

        val rankMap =
            try {
                sendCommand("uci")
                waitForToken(process, reader, "uciok")
                sendCommand("setoption name MultiPV value $multiPv")
                sendCommand("isready")
                waitForToken(process, reader, "readyok")
                sendCommand("position fen $safeFen")
                sendCommand("go depth $depth")
                collectMultiPvRanks(process, reader)
            } finally {
                terminateProcess(process, ::sendCommand)
            }

        return toEngineCandidates(fen, rankMap)
    }

    /** [batchResolveContinuations] that always searches the query position. */
    fun batchResolveContinuations(
        queryFen: String,
        candidates: List<Pair<java.util.UUID, String>>,
        options: DynamicAnalysisOptions = DynamicAnalysisOptions(),
    ): BatchContinuationResult = batchResolveContinuations(queryFen, candidates, options, null)

    /**
     * Searches [queryFen] and then each candidate `(id, fen)` in order on one shared Stockfish process.
     *
     * When [knownQueryResult] is given the query search is skipped. Candidates are searched only if the query search
     * COMPLETED. A FAILED candidate search triggers at most one engine restart per call; a second failure stops the
     * batch with `ENGINE_UNRESPONSIVE`. Never throws for engine failures; they are reported through
     * [BatchContinuationResult.fallbackReason] and per-result [SearchStatus].
     */
    fun batchResolveContinuations(
        queryFen: String,
        candidates: List<Pair<java.util.UUID, String>>,
        options: DynamicAnalysisOptions,
        knownQueryResult: ContinuationResult?,
    ): BatchContinuationResult {
        val safeQueryFen = toEngineFen(queryFen)
        // One bad stored candidate must not sink the whole query; it is skipped and never reaches the engine.
        val safeCandidates =
            candidates.mapNotNull { (id, fen) ->
                try {
                    id to toEngineFen(fen)
                } catch (_: IllegalArgumentException) {
                    logger.warn("Skipping candidate {} with an invalid FEN", id)
                    null
                }
            }
        val session =
            initBatchSession(options.multiPv)
                ?: return emptyBatchFallback("ENGINE_UNRESPONSIVE", candidates.size)

        return try {
            executeBatch(session, safeQueryFen, safeCandidates, options, knownQueryResult)
                .copy(shortlistedCount = candidates.size)
        } finally {
            session.close()
        }
    }

    private fun initBatchSession(multiPv: Int): BatchEngineSession? {
        val session = BatchEngineSession(multiPv)
        return if (session.initialize()) session else null
    }

    private fun emptyBatchFallback(
        reason: String,
        count: Int,
    ): BatchContinuationResult =
        BatchContinuationResult(
            queryResult = ContinuationResult(SearchStatus.FAILED, 0, emptyList()),
            candidateResults = emptyMap(),
            fallbackReason = reason,
            shortlistedCount = count,
            engineAttemptedCount = 0,
            engineCompletedCount = 0,
        )

    private fun executeBatch(
        session: BatchEngineSession,
        queryFen: String,
        candidates: List<Pair<java.util.UUID, String>>,
        options: DynamicAnalysisOptions,
        knownQueryResult: ContinuationResult? = null,
    ): BatchContinuationResult {
        val queryResult = knownQueryResult ?: session.searchPosition(queryFen, options)
        if (queryResult.status != SearchStatus.COMPLETED) {
            val reason = if (session.isAlive()) "QUERY_ANALYSIS_FAILED" else "ENGINE_UNRESPONSIVE"
            return BatchContinuationResult(
                queryResult = queryResult,
                candidateResults = emptyMap(),
                fallbackReason = reason,
                shortlistedCount = candidates.size,
                engineAttemptedCount = 0,
                engineCompletedCount = 0,
            )
        }

        return evaluateCandidates(session, queryResult, candidates, options)
    }

    private fun evaluateCandidates(
        session: BatchEngineSession,
        queryResult: ContinuationResult,
        candidates: List<Pair<java.util.UUID, String>>,
        options: DynamicAnalysisOptions,
    ): BatchContinuationResult {
        val candidateResults = mutableMapOf<java.util.UUID, ContinuationResult>()
        var attempted = 0
        var completed = 0
        var fallbackReason: String? = null
        var restarts = 0

        for ((id, fen) in candidates) {
            attempted++
            val result = session.searchPosition(fen, options)
            candidateResults[id] = result
            when (result.status) {
                SearchStatus.COMPLETED -> completed++
                SearchStatus.INTERRUPTED -> {}
                SearchStatus.FAILED -> {
                    val (newRestarts, success) = handleCandidateFailure(session, restarts)
                    restarts = newRestarts
                    if (!success) {
                        fallbackReason = "ENGINE_UNRESPONSIVE"
                        break
                    }
                }
            }
        }

        return BatchContinuationResult(
            queryResult = queryResult,
            candidateResults = candidateResults,
            fallbackReason = fallbackReason,
            shortlistedCount = candidates.size,
            engineAttemptedCount = attempted,
            engineCompletedCount = completed,
        )
    }

    private fun handleCandidateFailure(
        session: BatchEngineSession,
        restarts: Int,
    ): Pair<Int, Boolean> {
        if (restarts >= 1) return Pair(restarts, false)
        val restarted = session.tryRestart()
        return Pair(restarts + 1, restarted)
    }

    private inner class BatchEngineSession(
        private val multiPv: Int,
    ) : AutoCloseable {
        private var process: Process? = null
        private var reader: BufferedReader? = null
        private var writer: OutputStreamWriter? = null

        fun initialize(): Boolean =
            try {
                val proc = startProcess()
                process = proc
                reader = BufferedReader(InputStreamReader(proc.inputStream))
                writer = OutputStreamWriter(proc.outputStream)
                performHandshake()
                true
            } catch (e: Exception) {
                logger.warn("Failed to initialize Stockfish process", e)
                close()
                false
            }

        fun tryRestart(): Boolean {
            close()
            return initialize()
        }

        fun isAlive(): Boolean = process?.isAlive == true

        private fun sendCommand(cmd: String) {
            val w = writer ?: throw java.io.IOException("Stockfish writer not available")
            w.write("$cmd\n")
            w.flush()
        }

        private fun performHandshake() {
            val proc = process ?: throw IOException("Stockfish process not available")
            val r = reader ?: throw IOException("Stockfish reader not available")
            sendCommand("uci")
            waitForToken(proc, r, "uciok")
            sendCommand("setoption name MultiPV value $multiPv")
            sendCommand("isready")
            waitForToken(proc, r, "readyok")
        }

        fun searchPosition(
            fen: String,
            options: DynamicAnalysisOptions,
        ): ContinuationResult {
            val r = reader ?: return ContinuationResult(SearchStatus.FAILED, 0, emptyList())
            return try {
                sendCommand("position fen $fen")
                sendCommand("go depth ${options.depth}")
                readSearchWithWatchdog(r, options)
            } catch (e: Exception) {
                logger.warn("Search command failed", e)
                destroyProcess()
                ContinuationResult(SearchStatus.FAILED, 0, emptyList())
            }
        }

        private fun readSearchWithWatchdog(
            r: BufferedReader,
            options: DynamicAnalysisOptions,
        ): ContinuationResult {
            val searchFuture =
                engineExecutor.submit(
                    java.util.concurrent.Callable {
                        collectPvOutput(r)
                    },
                )

            return try {
                val (depth, pvs) = searchFuture.get(options.watchdogTimeoutMs, TimeUnit.MILLISECONDS)
                ContinuationResult(SearchStatus.COMPLETED, depth, pvs)
            } catch (e: TimeoutException) {
                logger.debug("Search timed out, recovering via watchdog: {}", e.message)
                recoverFromTimeout(searchFuture, options.drainTimeoutMs)
            } catch (e: Exception) {
                if (e is InterruptedException) Thread.currentThread().interrupt()
                logger.warn("Search execution failed", e)
                destroyProcess()
                ContinuationResult(SearchStatus.FAILED, 0, emptyList())
            }
        }

        private fun recoverFromTimeout(
            searchFuture: java.util.concurrent.Future<Pair<Int, List<PrincipalVariation>>>,
            drainTimeoutMs: Long,
        ): ContinuationResult =
            try {
                sendCommand("stop")
                val (depth, _) = searchFuture.get(drainTimeoutMs, TimeUnit.MILLISECONDS)
                ContinuationResult(SearchStatus.INTERRUPTED, depth, emptyList())
            } catch (e: Exception) {
                if (e is InterruptedException) Thread.currentThread().interrupt()
                logger.warn("recoverFromTimeout failed: ${e::class.java.simpleName}: ${e.message}", e)
                destroyProcess()
                ContinuationResult(SearchStatus.FAILED, 0, emptyList())
            }

        private fun collectPvOutput(r: BufferedReader): Pair<Int, List<PrincipalVariation>> {
            val pvMap = mutableMapOf<Int, PrincipalVariation>()
            var maxDepth = 0
            while (true) {
                val line = r.readLine() ?: break
                if (line.startsWith("bestmove")) break
                if (!line.startsWith("info ") || !line.contains(" pv ")) continue
                val pv = parsePvUpdate(line) ?: continue
                pvMap[pv.rank] = pv
                if (pv.achievedDepth > maxDepth) maxDepth = pv.achievedDepth
            }
            return Pair(maxDepth, pvMap.values.sortedBy { it.rank })
        }

        private fun destroyProcess() {
            try {
                process?.destroyForcibly()
            } catch (_: Exception) {
            }
        }

        override fun close() {
            try {
                process?.let { p ->
                    if (p.isAlive) {
                        sendCommand("quit")
                        p.waitFor(1, TimeUnit.SECONDS)
                    }
                }
            } catch (e: InterruptedException) {
                Thread.currentThread().interrupt()
                logger.debug("Interrupted while closing Stockfish batch session", e)
            } catch (_: Exception) {
            } finally {
                if (process?.isAlive == true) {
                    destroyProcess()
                }
            }
        }
    }

    /**
     * Runs a blocking engine read on [engineExecutor], bounded by [engineResponseTimeoutMs], mirroring the
     * batch session's watchdog. On timeout or interrupt the process is destroyed forcibly, which unblocks the
     * pending readLine; the interrupt flag is restored before rethrowing.
     */
    private fun <T> awaitEngine(
        process: Process,
        read: () -> T,
    ): T {
        val future = engineExecutor.submit(java.util.concurrent.Callable { read() })
        return try {
            future.get(engineResponseTimeoutMs, TimeUnit.MILLISECONDS)
        } catch (e: TimeoutException) {
            process.destroyForcibly()
            future.cancel(true)
            throw IOException("Stockfish did not respond within ${engineResponseTimeoutMs}ms", e)
        } catch (e: InterruptedException) {
            process.destroyForcibly()
            future.cancel(true)
            Thread.currentThread().interrupt()
            throw e
        } catch (e: ExecutionException) {
            throw e.cause ?: e
        }
    }

    private fun waitForToken(
        process: Process,
        reader: BufferedReader,
        token: String,
    ) = awaitEngine(process) {
        while (true) {
            val line = reader.readLine() ?: throw IOException("Stockfish closed its output before '$token'")
            if (line == token) break
        }
    }

    private fun collectMultiPvRanks(
        process: Process,
        reader: BufferedReader,
    ): Map<Int, Pair<String, EvalScore>> =
        awaitEngine(process) {
            val rankMap = mutableMapOf<Int, Pair<String, EvalScore>>()
            while (true) {
                val line = reader.readLine() ?: throw IOException("Stockfish closed its output before bestmove")
                if (line.startsWith("info ") && line.contains(" multipv ")) {
                    parseMultiPvLine(line)?.let { (rank, uciMove, score) -> rankMap[rank] = Pair(uciMove, score) }
                }
                if (line.startsWith("bestmove")) break
            }
            rankMap
        }

    /** Sends `quit`, waits briefly for a clean exit, then always destroys the process. Never throws. */
    private fun terminateProcess(
        process: Process,
        sendCommand: (String) -> Unit,
    ) {
        try {
            sendCommand("quit")
            process.waitFor(5, TimeUnit.SECONDS)
        } catch (e: InterruptedException) {
            Thread.currentThread().interrupt()
            logger.debug("Interrupted while waiting for Stockfish to quit", e)
        } catch (e: IOException) {
            logger.debug("Failed to send quit to Stockfish", e)
        } finally {
            process.destroyForcibly()
        }
    }

    private fun toEngineCandidates(
        fen: String,
        rankMap: Map<Int, Pair<String, EvalScore>>,
    ): List<EngineCandidate> =
        rankMap.entries
            .sortedBy { it.key }
            .mapNotNull { entry ->
                val rank = entry.key
                val (uciMove, score) = entry.value
                val sanMove = convertUciToSan(fen, uciMove)
                if (sanMove.isBlank() || sanMove == "(none)") {
                    null
                } else {
                    val evalStr = score.cp?.let { "${it}cp" } ?: score.mate?.let { "mate $it" } ?: "N/A"
                    logger.debug("MultiPV rank output: rank={} uciMove={} sanMove={} score={}", rank, uciMove, sanMove, evalStr)
                    EngineCandidate(move = sanMove, score = score)
                }
            }

    /**
     * Analyzes an untouched base FEN position independently to determine its baseline evaluation and engine best move,
     * and separately evaluates the resulting position after each historical SAN move.
     *
     * Evaluation Perspective Normalization:
     * Stockfish UCI outputs scores relative to whichever side is to move in the evaluated position.
     * - Baseline (`uciMove == null`): Evaluates the untouched position where the user is to move. Score is returned as-is.
     * - Historical Move (`uciMove != null`): Evaluates the position 1 ply later where the opponent is to move. The score
     *   is inverted (`invert = true`) so that all returned scores are normalized to the baseline player-to-move perspective.
     *   This allows direct subtraction (`bestMoveEvalCp - moveEvalCp`) when computing evaluation loss.
     */
    fun analyze(
        fen: String,
        depth: Int,
        historicalSanMoves: List<String>,
    ): Map<String, PositionAnalysis> {
        val safeFen = toEngineFen(fen)
        val process = startProcess()
        val reader = BufferedReader(InputStreamReader(process.inputStream))
        val writer = OutputStreamWriter(process.outputStream)

        fun sendCommand(cmd: String) {
            writer.write("$cmd\n")
            writer.flush()
        }

        try {
            sendCommand("uci")
            waitForToken(process, reader, "uciok")

            val results = mutableMapOf<String, PositionAnalysis>()

            // 1. Analyze baseline position independently (untouched FEN with no move applied)
            val baselineAnalysis = awaitEngine(process) { runGoDepth(safeFen, null, depth, reader, ::sendCommand) }
            results["baseline"] = baselineAnalysis.copy(bestMove = convertUciToSan(fen, baselineAnalysis.bestMove))

            // 2. Separately analyze each user-played historical SAN move from the same base FEN
            val board = Board()
            board.loadFromFen(fen)
            for (sanMove in historicalSanMoves) {
                val move = parseSanMove(board, sanMove, fen) ?: continue
                // Engine failures (timeout, EOF, broken pipe) propagate: the process is no longer usable.
                val moveAnalysis = awaitEngine(process) { runGoDepth(safeFen, move.toString(), depth, reader, ::sendCommand) }
                board.doMove(move)
                results[sanMove] = moveAnalysis.copy(bestMove = convertUciToSan(board.fen, moveAnalysis.bestMove))
                board.undoMove()
            }
            return results
        } finally {
            terminateProcess(process, ::sendCommand)
        }
    }

    /** Resolves [sanMove] against [board] without changing it; logs and returns null when it is not a legal SAN move. */
    private fun parseSanMove(
        board: Board,
        sanMove: String,
        fen: String,
    ): Move? =
        try {
            if (board.doMove(sanMove)) {
                board.undoMove()
            } else {
                logger.warn("Could not parse SAN: $sanMove in FEN: $fen")
                null
            }
        } catch (e: Exception) {
            logger.error("Failed to parse move $sanMove", e)
            null
        }

    /**
     * Evaluates a single SAN move played from position [fen] at depth [depth].
     * Normalizes the score to the perspective of the player making the move in [fen].
     */
    fun evaluateSingleMove(
        fen: String,
        sanMove: String,
        depth: Int = 16,
    ): PositionAnalysis? {
        val safeFen = toEngineFen(fen)
        val board = Board()
        try {
            board.loadFromFen(fen)
            if (!board.doMove(sanMove)) {
                return null
            }
            val move = board.undoMove()
            val uciMove = move.toString()

            val process = startProcess()
            val reader = BufferedReader(InputStreamReader(process.inputStream))
            val writer = OutputStreamWriter(process.outputStream)

            fun sendCommand(cmd: String) {
                writer.write("$cmd\n")
                writer.flush()
            }

            try {
                sendCommand("uci")
                waitForToken(process, reader, "uciok")
                return awaitEngine(process) { runGoDepth(safeFen, uciMove, depth, reader, ::sendCommand) }
            } finally {
                terminateProcess(process, ::sendCommand)
            }
        } catch (e: Exception) {
            logger.error("Failed to evaluate single move $sanMove in FEN $fen", e)
            return null
        }
    }

    /**
     * Executes the `go depth` UCI command for a specific FEN and optional move sequence.
     *
     * @param fen The baseline FEN position
     * @param uciMove An optional move in UCI coordinate notation to evaluate the resulting position
     * @param depth The depth to run the engine to
     * @param reader The BufferedReader connected to Stockfish's stdout
     * @param sendCommand A function to send commands to Stockfish's stdin
     * @return The analysis results containing best move and evaluation score
     */
    internal fun runGoDepth(
        fen: String,
        uciMove: String?,
        depth: Int,
        reader: BufferedReader,
        sendCommand: (String) -> Unit,
    ): PositionAnalysis {
        val movesStr = if (uciMove == null) "" else " moves $uciMove"
        sendCommand("position fen $fen$movesStr")
        sendCommand("go depth $depth")

        var bestMove = ""
        var cp: Int? = null
        var mate: Int? = null

        while (true) {
            val line = reader.readLine() ?: throw IOException("Stockfish closed its output before bestmove")

            if (line.startsWith("info ") && line.contains(" score ")) {
                val parsedScore = parseEngineScore(line, invert = uciMove != null)
                if (parsedScore != null) {
                    cp = parsedScore.cp
                    mate = parsedScore.mate
                }
            }

            if (line.startsWith("bestmove")) {
                bestMove = line.split("\\s+".toRegex()).getOrNull(1) ?: ""
                break
            }
        }
        return PositionAnalysis(bestMove = bestMove, score = EvalScore(cp, mate))
    }

    private fun convertUciToSan(
        fen: String,
        uci: String,
    ): String {
        if (uci.isBlank() || uci == "(none)") return ""
        val board = Board()
        board.loadFromFen(fen)
        val legalMoves = board.legalMoves()
        val move = legalMoves.find { it.toString() == uci } ?: return uci
        val ml = MoveList(fen)
        ml.add(move)
        return ml.toSan().trim()
    }

    /**
     * Runs a single-line Stockfish search on [fen] to [targetDepth] and returns the full, untruncated principal
     * variation.
     *
     * Without [reader] it starts a subprocess (1 thread, 16 MB hash), waits for `readyok` within the engine response
     * timeout, then blocks up to [timeoutMs] milliseconds for the search. It never throws on that path: a timeout, IO
     * failure or interrupt (the interrupt flag is restored) is logged and returns
     * `FullPvAnalysisResult(0, emptyList())`, and the process is always closed. When [reader] is supplied (test seam),
     * no subprocess is started; commands go to [sendCommand], output is parsed from [reader] with no timeout, and
     * exceptions propagate.
     */
    fun analyzeFullPv(
        fen: String,
        targetDepth: Int = 10,
        timeoutMs: Long = 5000L,
        reader: BufferedReader? = null,
        sendCommand: (String) -> Unit = {},
    ): FullPvAnalysisResult {
        val safeFen = toEngineFen(fen)
        return if (reader != null) {
            sendCommand("uci\nisready\nposition fen $safeFen\ngo depth $targetDepth")
            FullPvParser.parseFullPvOutput(reader)
        } else {
            val context = SubprocessContext(processStarter, resolvedExecutablePath)
            try {
                context.start()
                context.send("uci\nsetoption name Threads value $UCI_THREADS\nsetoption name Hash value $UCI_HASH_MB")
                context.send("setoption name Ponder value $UCI_PONDER\nisready")
                val proc = context.process ?: throw IOException("Stockfish process not available")
                context.reader?.let { waitForToken(proc, it, "readyok") }
                context.send("position fen $safeFen\ngo depth $targetDepth")
                val future =
                    engineExecutor.submit(
                        java.util.concurrent.Callable { FullPvParser.parseFullPvOutput(context.reader!!) },
                    )
                future.get(timeoutMs, TimeUnit.MILLISECONDS)
            } catch (e: Exception) {
                if (e is InterruptedException) Thread.currentThread().interrupt()
                logger.warn("analyzeFullPv failed for FEN {}", fen, e)
                FullPvAnalysisResult(0, emptyList())
            } finally {
                context.close()
            }
        }
    }

    /**
     * Resolves a tactical continuation from a position using bounded Stockfish search and forcing PV replay.
     */
    fun resolveForcingPvContinuation(
        fen: String,
        options: QuiescenceOptions = QuiescenceOptions(),
    ): PvContinuationResult {
        val safeFen = toEngineFen(fen)
        val board = validateAndLoadBoard(fen)
        val terminalRoot = checkTerminalRoot(board, fen)
        if (terminalRoot != null) {
            return terminalRoot
        }

        val context = SubprocessContext(processStarter = { _ -> startProcess() }, executablePath = resolvedExecutablePath)
        try {
            context.start()
        } catch (e: Exception) {
            logger.warn("Forcing PV search failed to start process for FEN {}", fen, e)
            context.close()
            return buildFallbackResult(fen, TerminationReason.ENGINE_ERROR)
        }

        val task =
            engineExecutor.submit<PvContinuationResult> {
                try {
                    val output = executeSearchWithOutput(context, safeFen, options)
                    replayForcingPv(board, fen, output.pvMoves, output.score, options, output.nodeLimitReached)
                } finally {
                    context.close()
                }
            }

        return try {
            task.get(options.timeoutMs, TimeUnit.MILLISECONDS)
        } catch (e: TimeoutException) {
            task.cancel(true)
            context.close()
            logger.debug("Forcing PV search timed out after {}ms for FEN {}", options.timeoutMs, fen, e)
            buildFallbackResult(fen, TerminationReason.TIMEOUT)
        } catch (e: Exception) {
            if (e is InterruptedException) Thread.currentThread().interrupt()
            task.cancel(true)
            context.close()
            logger.warn("Forcing PV search failed for FEN {}", fen, e)
            buildFallbackResult(fen, TerminationReason.ENGINE_ERROR)
        }
    }

    /**
     * Resolves a tactical continuation from a position with a provided reader and sendCommand,
     * enabling deterministic unit testing of the search output parsing and move replay.
     */
    fun resolveForcingPvContinuation(
        fen: String,
        options: QuiescenceOptions = QuiescenceOptions(),
        reader: BufferedReader,
        sendCommand: (String) -> Unit = {},
    ): PvContinuationResult {
        val safeFen = toEngineFen(fen)
        val board = validateAndLoadBoard(fen)
        val terminalRoot = checkTerminalRoot(board, fen)
        if (terminalRoot != null) {
            return terminalRoot
        }
        sendCommand("uci\nisready\nposition fen $safeFen\ngo depth ${options.maxDepth} nodes ${options.maxNodes}")
        val output = readSearchOutput(reader, sendCommand, options)
        return replayForcingPv(board, fen, output.pvMoves, output.score, options, output.nodeLimitReached)
    }

    private data class SearchOutput(
        val pvMoves: List<String>,
        val score: EvalScore?,
        val nodeLimitReached: Boolean,
    )

    private fun executeSearchWithOutput(
        context: SubprocessContext,
        fen: String,
        options: QuiescenceOptions,
    ): SearchOutput {
        if (context.isClosed()) {
            return SearchOutput(emptyList(), null, false)
        }
        context.send("uci\nisready\nposition fen $fen\ngo depth ${options.maxDepth} nodes ${options.maxNodes}")
        val r = context.reader ?: throw IllegalStateException("Reader unavailable")
        return readSearchOutput(r, context::send, options)
    }

    private fun readSearchOutput(
        reader: BufferedReader,
        sendCommand: (String) -> Unit,
        options: QuiescenceOptions,
    ): SearchOutput {
        var state = SearchOutput(emptyList(), null, false)
        while (true) {
            val line = reader.readLine() ?: break
            if (line.startsWith("info ")) {
                state = parseSearchInfo(line, options.maxNodes, state)
            } else if (line.startsWith("bestmove")) {
                break
            }
        }
        sendCommand("quit")
        return state
    }

    private fun parseSearchInfo(
        line: String,
        maxNodes: Long,
        current: SearchOutput,
    ): SearchOutput {
        val score = parseEngineScore(line, invert = true) ?: current.score
        val nodeLimitReached = current.nodeLimitReached || isNodeLimitLine(line, maxNodes)
        val extractedPv = extractPvMoves(line)
        val pvMoves = if (extractedPv.isNotEmpty()) extractedPv else current.pvMoves
        return SearchOutput(pvMoves, score, nodeLimitReached)
    }

    private fun isNodeLimitLine(
        line: String,
        maxNodes: Long,
    ): Boolean {
        if (!line.contains(" nodes ")) return false
        val tokens = line.split("\\s+".toRegex())
        val idx = tokens.indexOf("nodes")
        if (idx == -1 || idx + 1 >= tokens.size) return false
        val nodes = tokens[idx + 1].toLongOrNull() ?: return false
        return nodes >= maxNodes
    }

    private fun extractPvMoves(line: String): List<String> {
        if (!line.contains(" pv ")) return emptyList()
        val tokens = line.split("\\s+".toRegex())
        val idx = tokens.indexOf("pv")
        if (idx == -1 || idx + 1 >= tokens.size) return emptyList()
        return tokens.subList(idx + 1, tokens.size).filter { it.isNotBlank() }
    }

    private fun replayForcingPv(
        board: Board,
        originalFen: String,
        pvMoves: List<String>,
        score: EvalScore?,
        options: QuiescenceOptions,
        nodeLimitReached: Boolean,
    ): PvContinuationResult {
        if (pvMoves.isEmpty()) {
            val reason = if (nodeLimitReached) TerminationReason.NODE_LIMIT else TerminationReason.QUIET_STOP
            return buildFallbackResult(originalFen, reason).copy(score = score)
        }

        val appliedUci = mutableListOf<String>()
        val appliedSan = mutableListOf<String>()
        var terminationReason = TerminationReason.PV_EXHAUSTED
        var isTerminal = false

        for (uciMove in pvMoves) {
            if (appliedUci.size >= options.maxPlies) {
                terminationReason = TerminationReason.PLY_LIMIT
                break
            }
            val outcome = applyNextForcingMove(board, uciMove, appliedUci, appliedSan)
            if (outcome != null) {
                terminationReason = outcome.first
                isTerminal = outcome.second
                break
            }
        }

        return PvContinuationResult(
            originalFen = originalFen,
            terminalFen = board.fen,
            moves = appliedUci,
            sanMoves = appliedSan,
            score = score,
            pliesResolved = appliedUci.size,
            isTerminal = isTerminal,
            terminationReason = terminationReason,
        )
    }

    private fun applyNextForcingMove(
        board: Board,
        uciMove: String,
        appliedUci: MutableList<String>,
        appliedSan: MutableList<String>,
    ): Pair<TerminationReason, Boolean>? {
        val move =
            board.legalMoves().find { it.toString() == uciMove }
                ?: return Pair(TerminationReason.PV_EXHAUSTED, false)

        if (!isForcingMove(board, move)) {
            return Pair(TerminationReason.QUIET_STOP, false)
        }

        val ml = MoveList(board.fen)
        ml.add(move)
        val san = ml.toSan().trim()

        board.doMove(move)
        appliedUci.add(uciMove)
        appliedSan.add(san)

        if (board.isMated || board.isDraw || board.isStaleMate) {
            return Pair(TerminationReason.TERMINAL, true)
        }
        return null
    }

    /**
     * Fixed UCI options and engine timeout, plus stateless helpers for UCI output parsing and engine-binary
     * identification that callers can use without a running engine.
     */
    companion object {
        /** Engine `Threads` option used by [analyzeFullPv]. */
        const val UCI_THREADS: Int = 1

        /** Engine `Hash` size in MB used by [analyzeFullPv]. */
        const val UCI_HASH_MB: Int = 16

        /** Engine `Ponder` option used by [analyzeFullPv]. */
        const val UCI_PONDER: Boolean = false

        /** Upper bound for one engine read phase (handshake or one search) before the process is killed. */
        const val DEFAULT_ENGINE_RESPONSE_TIMEOUT_MS: Long = 60_000L

        /** Delegates to [StockfishExecutableResolver.resolveExecutableFile]. */
        fun resolveExecutableFile(command: String): File? = StockfishExecutableResolver.resolveExecutableFile(command)

        /** Delegates to [StockfishExecutableResolver.computeFileSha256]. */
        fun computeFileSha256(file: File): String = StockfishExecutableResolver.computeFileSha256(file)

        /** Delegates to [StockfishExecutableResolver.computeFallbackDigest]. */
        fun computeFallbackDigest(command: String): String = StockfishExecutableResolver.computeFallbackDigest(command)

        /**
         * Parses a UCI `info ... pv ...` line; `null` when it is not one or the PV is empty. Missing `depth` reads as 0
         * and missing `multipv` as rank 1.
         */
        fun parsePvUpdate(line: String): PrincipalVariation? {
            if (!line.startsWith("info ") || !line.contains(" pv ")) return null
            val tokens = line.trim().split("\\s+".toRegex())
            val depthIdx = tokens.indexOf("depth")
            val depth = if (depthIdx != -1 && depthIdx + 1 < tokens.size) tokens[depthIdx + 1].toIntOrNull() ?: 0 else 0
            val multipvIdx = tokens.indexOf("multipv")
            val rank = if (multipvIdx != -1 && multipvIdx + 1 < tokens.size) tokens[multipvIdx + 1].toIntOrNull() ?: 1 else 1
            val pvIdx = tokens.indexOf("pv")
            if (pvIdx == -1 || pvIdx + 1 >= tokens.size) return null
            val moves = tokens.subList(pvIdx + 1, tokens.size).filter { it.isNotBlank() }
            return PrincipalVariation(rank = rank, moves = moves, achievedDepth = depth)
        }

        /**
         * Parses a UCI `info ... multipv N ... score ... pv ...` line into (rank, first PV move in UCI, score relative
         * to the side to move); `null` when any of the three is missing or unparseable.
         */
        fun parseMultiPvLine(line: String): Triple<Int, String, EvalScore>? {
            if (!line.contains(" multipv ") || !line.contains(" pv ")) return null
            val tokens = line.split("\\s+".toRegex())

            val multipvIdx = tokens.indexOf("multipv")
            if (multipvIdx == -1 || multipvIdx + 1 >= tokens.size) return null
            val rank = tokens[multipvIdx + 1].toIntOrNull() ?: return null

            val pvIdx = tokens.indexOf("pv")
            if (pvIdx == -1 || pvIdx + 1 >= tokens.size) return null
            val uciMove = tokens[pvIdx + 1]

            val score = parseEngineScore(line, invert = false) ?: return null

            return Triple(rank, uciMove, score)
        }

        /**
         * Reads the `score cp|mate N` of a UCI `info` line; `null` when absent or unparseable.
         *
         * With [invert] the score is flipped to the other side's perspective (cp negated, mate distance adjusted for
         * the extra move, and `mate 0` becomes `mate 1`). Without it, `mate 0` returns `null`.
         */
        fun parseEngineScore(
            line: String,
            invert: Boolean = false,
        ): EvalScore? {
            if (!line.contains(" score ")) return null
            val tokens = line.split("\\s+".toRegex())
            val scoreIdx = tokens.indexOf("score")
            if (scoreIdx == -1 || scoreIdx + 2 >= tokens.size) return null

            val type = tokens[scoreIdx + 1]
            val value = tokens[scoreIdx + 2].toIntOrNull() ?: return null

            return when (type) {
                "cp" -> parseCpScore(value, invert)
                "mate" -> parseMateScore(value, invert)
                else -> null
            }
        }

        private fun parseCpScore(
            value: Int,
            invert: Boolean,
        ): EvalScore = EvalScore(cp = if (invert) -value else value, mate = null)

        private fun parseMateScore(
            value: Int,
            invert: Boolean,
        ): EvalScore? =
            if (!invert) {
                if (value == 0) null else EvalScore(cp = null, mate = value)
            } else {
                when {
                    value == 0 -> EvalScore(cp = null, mate = 1)
                    value < 0 -> EvalScore(cp = null, mate = -value + 1)
                    else -> EvalScore(cp = null, mate = -value)
                }
            }
    }
}

private class SubprocessContext(
    private val processStarter: (List<String>) -> Process,
    private val executablePath: String,
) : AutoCloseable {
    private val logger = LoggerFactory.getLogger(SubprocessContext::class.java)
    private val lock = Any()

    @Volatile
    private var closed = false

    var process: Process? = null
    var reader: BufferedReader? = null
    var writer: OutputStreamWriter? = null

    fun start() {
        synchronized(lock) {
            if (closed) return
            val proc = processStarter(listOf(executablePath))
            process = proc
            reader = BufferedReader(InputStreamReader(proc.inputStream))
            writer = OutputStreamWriter(proc.outputStream)
        }
    }

    fun send(cmd: String) {
        val w = writer ?: throw IllegalStateException("Writer unavailable")
        w.write("$cmd\n")
        w.flush()
    }

    fun isClosed(): Boolean = closed

    override fun close() {
        synchronized(lock) {
            closed = true
            try {
                reader?.close()
            } catch (e: Exception) {
                logger.debug("Reader close exception", e)
            }
            try {
                writer?.close()
            } catch (e: Exception) {
                logger.debug("Writer close exception", e)
            }
            val proc = process
            if (proc != null) {
                proc.destroyForcibly()
                try {
                    proc.waitFor()
                } catch (e: InterruptedException) {
                    Thread.currentThread().interrupt()
                    logger.debug("Interrupted during process wait", e)
                }
            }
        }
    }
}

private fun validateAndLoadBoard(fen: String): Board {
    if (fen.isBlank() || fen.split(" ").size < 4) {
        throw IllegalArgumentException("Invalid FEN: $fen")
    }
    val board = Board()
    try {
        board.loadFromFen(fen)
    } catch (e: Exception) {
        throw IllegalArgumentException("Invalid FEN: $fen", e)
    }
    return board
}

private fun checkTerminalRoot(
    board: Board,
    fen: String,
): PvContinuationResult? {
    if (!board.isMated && !board.isDraw && !board.isStaleMate) {
        return null
    }
    return buildFallbackResult(fen, TerminationReason.TERMINAL).copy(isTerminal = true)
}

private fun buildFallbackResult(
    fen: String,
    reason: TerminationReason,
): PvContinuationResult =
    PvContinuationResult(
        originalFen = fen,
        terminalFen = fen,
        moves = emptyList(),
        sanMoves = emptyList(),
        score = null,
        pliesResolved = 0,
        isTerminal = false,
        terminationReason = reason,
    )

private fun isForcingMove(
    board: Board,
    move: Move,
): Boolean {
    if (board.isKingAttacked) {
        return true
    }
    val isCapture =
        board.getPiece(move.to) != Piece.NONE ||
            (board.getPiece(move.from).pieceType == PieceType.PAWN && move.from.file != move.to.file)
    if (isCapture) {
        return true
    }
    if (move.promotion != Piece.NONE) {
        return true
    }
    board.doMove(move)
    val givesCheck = board.isKingAttacked
    board.undoMove()
    return givesCheck
}
