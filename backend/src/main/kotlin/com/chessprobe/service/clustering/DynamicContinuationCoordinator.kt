package com.chessprobe.service.clustering

import com.chessprobe.config.PositionClusteringProperties
import com.chessprobe.domain.Position
import com.chessprobe.domain.clustering.PositionContinuationArtifact
import com.chessprobe.domain.clustering.PositionContinuationStatus
import com.chessprobe.domain.clustering.TacticalResolutionStatus
import com.chessprobe.domain.continuation.TerminationReason
import com.chessprobe.repository.PositionRepository
import com.chessprobe.repository.clustering.PositionContinuationArtifactRepository
import com.chessprobe.service.PvContinuationResult
import com.chessprobe.service.QuiescenceOptions
import com.chessprobe.service.StockfishExecutableResolver
import com.chessprobe.service.StockfishService
import com.chessprobe.service.similarity.SimilarityConcurrencyManager
import com.github.bhlangonijr.chesslib.Board
import com.github.bhlangonijr.chesslib.Piece
import com.github.bhlangonijr.chesslib.PieceType
import com.github.bhlangonijr.chesslib.move.Move
import org.slf4j.LoggerFactory
import org.springframework.beans.factory.DisposableBean
import org.springframework.beans.factory.annotation.Value
import org.springframework.data.domain.PageRequest
import org.springframework.scheduling.annotation.Scheduled
import org.springframework.stereotype.Service
import org.springframework.transaction.TransactionDefinition
import org.springframework.transaction.support.TransactionTemplate
import java.io.BufferedReader
import java.security.MessageDigest
import java.time.Instant
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicLong

/** A position's nominal engine line followed by its forcing (quiescence) continuation; all moves are UCI. */
data class TacticalContinuation(
    /** Depth (plies) the nominal search reached. */
    val achievedDepth: Int,
    /** Nominal PV from the root, converted to UCI. */
    val nominalMoves: List<String>,
    /** Forcing moves replayed after the nominal line; empty when the nominal line ends the game. */
    val continuationMoves: List<String>,
    /** [nominalMoves] followed by [continuationMoves]. */
    val resolvedMoves: List<String>,
    /** Position after [resolvedMoves]. */
    val terminalFen: String,
    /** Why the forcing replay stopped. */
    val terminationReason: TerminationReason,
    /** [terminationReason] mapped to resolved, incomplete or operational failure. */
    val resolutionStatus: TacticalResolutionStatus,
)

/**
 * The nominal Stockfish search did not reach its target depth. [terminationReason] is `TIMEOUT` when it used its whole
 * time budget and `ENGINE_ERROR` when it ended sooner (engine failed to start, crashed or was interrupted).
 */
class NominalSearchAbortedException(
    /** Why the search ended: `TIMEOUT` or `ENGINE_ERROR`. */
    val terminationReason: TerminationReason,
    message: String,
) : IllegalStateException(message)

/** What [DynamicContinuationCoordinator.resolveForQuery] did. */
sealed interface QueryResolveOutcome {
    /** Another worker holds the row, or saved it since the request began: read it instead. */
    data object Held : QueryResolveOutcome

    /** This call ran the engine; [continuation] is `null` when the engine could not finish the line. */
    data class Ran(
        /** The computed line, also when saving it lost the lease. */
        val continuation: TacticalContinuation?,
    ) : QueryResolveOutcome
}

/**
 * Computes and caches per-position tactical continuations ([PositionContinuationArtifact]) keyed by
 * position and engine/search config hash, for dynamic clustering.
 *
 * Owns a single daemon worker thread that drains a bounded in-memory precompute queue and runs blocking
 * Stockfish searches; at startup, when idle and on a schedule it re-enqueues positions whose artifact is
 * stale-leased or failed (below [MAX_RETRIES]). Concurrent workers coordinate through a DB lease of
 * [LEASE_DURATION_SECONDS] on the artifact row, and each write commits in its own REQUIRES_NEW transaction.
 * The queue holds at most [queueCapacity] position ids; further enqueues are dropped and counted. When a
 * [concurrencyManager] is given, the worker starts its next position only while no engine permit is held, so live
 * similarity searches, game analysis and cluster evaluation go first; a position already started runs to completion.
 */
@Service
class DynamicContinuationCoordinator(
    private val artifactRepository: PositionContinuationArtifactRepository,
    private val positionRepository: PositionRepository,
    private val stockfishService: StockfishService,
    private val properties: PositionClusteringProperties,
    transactionTemplate: TransactionTemplate,
    @Value("\${chess.stockfish.path:stockfish}")
    private val stockfishPath: String = "stockfish",
    val queueCapacity: Int = 10000,
    @Value("\${chessprobe.continuation.precompute-timeout-ms:$DEFAULT_PRECOMPUTE_TIMEOUT_MS}")
    private val precomputeTimeoutMs: Long = DEFAULT_PRECOMPUTE_TIMEOUT_MS,
    private val concurrencyManager: SimilarityConcurrencyManager? = null,
    private val engineDigestProvider: (() -> String)? = null,
    @Value("\${chess.stockfish.build-id:}")
    private val engineBuildId: String = "",
) : DisposableBean {
    private val logger = LoggerFactory.getLogger(DynamicContinuationCoordinator::class.java)

    init {
        require(precomputeTimeoutMs > 0 && precomputeTimeoutMs * ALLOWANCE_LEASE_FACTOR < LEASE_DURATION_SECONDS * 1000) {
            "chessprobe.continuation.precompute-timeout-ms must be in 1 until ${LEASE_DURATION_SECONDS * 1000 / ALLOWANCE_LEASE_FACTOR}, " +
                "but was: $precomputeTimeoutMs"
        }
    }

    /** Search limits for every precompute, with the configured [precomputeTimeoutMs]. */
    private val precomputeOptions = defaultQuiescenceOptions(precomputeTimeoutMs)

    /**
     * Every repository write gets its own physical transaction (REQUIRES_NEW), even if a caller
     * already holds one: the lease must commit and become visible to other workers on its own, and
     * the Stockfish searches between writes must never extend a transaction this class opened.
     */
    private val writeTransaction =
        TransactionTemplate(
            requireNotNull(transactionTemplate.transactionManager) { "TransactionTemplate has no transaction manager" },
        ).apply { propagationBehavior = TransactionDefinition.PROPAGATION_REQUIRES_NEW }

    /**
     * Config hash for the default search settings and the engine build (`chess.stockfish.build-id` when set,
     * else the SHA-256 of the resolved binary, or a fallback digest of the path when it cannot be resolved). Computed once at construction.
     */
    val defaultConfigHash: String =
        computeConfigHash(
            engineDigest = resolveDefaultEngineDigest(),
            quiescenceTimeoutMs = precomputeTimeoutMs,
        )

    private fun resolveDefaultEngineDigest(): String {
        val customDigest = engineDigestProvider?.invoke()
        if (customDigest != null) return customDigest
        if (engineBuildId.isNotBlank()) return "build:$engineBuildId"
        val resolved = StockfishExecutableResolver.resolveExecutableFile(stockfishPath)
        return if (resolved != null) {
            StockfishExecutableResolver.computeFileSha256(resolved)
        } else {
            StockfishExecutableResolver.computeFallbackDigest(stockfishPath)
        }
    }

    private val precomputeQueue = LinkedBlockingQueue<UUID>(queueCapacity)
    private val queuedPositions = ConcurrentHashMap.newKeySet<UUID>()
    private val droppedPositionsCount = AtomicLong(0)
    private val recoveredPositionsCount = AtomicLong(0)

    @Volatile
    private var isShuttingDown = false

    /** Positions rejected by [enqueuePositions] because the queue was full, since startup. */
    fun getDroppedPositionsCount(): Long = droppedPositionsCount.get()

    /** Positions re-enqueued by recovery sweeps since startup. */
    fun getRecoveredPositionsCount(): Long = recoveredPositionsCount.get()

    /** Position ids waiting in the queue (excludes the one being processed). */
    fun getQueueSize(): Int = precomputeQueue.size

    /** Position ids waiting or currently being processed; used to de-duplicate enqueues. */
    fun getQueuedPositionsCount(): Int = queuedPositions.size

    @Volatile
    private var workerIdle = false

    private val precomputeExecutor: ExecutorService =
        Executors.newSingleThreadExecutor { r ->
            val thread = Thread(r, "dynamic-continuation-precompute")
            thread.isDaemon = true
            thread
        }

    init {
        precomputeExecutor.submit {
            try {
                recoverEligiblePositions(batchSize = 100)
            } catch (e: Exception) {
                logger.warn("Initial startup recovery sweep encountered an error", e)
            }
            processPrecomputeQueue()
        }
    }

    override fun destroy() {
        isShuttingDown = true
        precomputeExecutor.shutdown()
        // Wake an idle worker at once; a running computation gets the grace period, since an aborted one burns a retry.
        if (workerIdle) precomputeExecutor.shutdownNow()
        try {
            if (!precomputeExecutor.awaitTermination(2, TimeUnit.SECONDS)) {
                precomputeExecutor.shutdownNow()
            }
        } catch (e: InterruptedException) {
            logger.info("Interrupted during executor termination, forcing shutdown", e)
            precomputeExecutor.shutdownNow()
            Thread.currentThread().interrupt()
        }
    }

    /**
     * Queues positions for background continuation precompute; returns without waiting.
     *
     * Ids already queued or in progress are skipped. When the queue is full the id is dropped, counted in
     * [getDroppedPositionsCount] (one warning per call, not per id) and left for a later recovery sweep, which only
     * finds positions that already have an artifact row. No-op once shutdown has started.
     */
    fun enqueuePositions(positionIds: Collection<UUID>) {
        if (isShuttingDown) return
        var dropped = 0L
        for (id in positionIds) {
            if (queuedPositions.add(id) && !precomputeQueue.offer(id)) {
                queuedPositions.remove(id)
                dropped++
            }
        }
        if (dropped > 0) {
            droppedPositionsCount.addAndGet(dropped)
            logger.warn("Precompute queue full (capacity={}), dropped {} position(s) for the recovery sweep", queueCapacity, dropped)
        }
    }

    /**
     * Enqueues up to [batchSize] positions (oldest first) whose [defaultConfigHash] artifact is unfinished: FAILED
     * or PENDING with an expired lease, and under [MAX_RETRIES]. Returns how many were newly queued.
     *
     * Stops early when the queue is full. A failing lookup is swallowed and yields 0; returns 0 during shutdown.
     */
    fun recoverEligiblePositions(batchSize: Int = 100): Int {
        if (isShuttingDown) return 0
        val pageable = PageRequest.of(0, batchSize)
        val now = Instant.now()
        val eligible =
            runCatching {
                positionRepository.findEligiblePositionsForContinuation(
                    configHash = defaultConfigHash,
                    now = now,
                    maxRetries = MAX_RETRIES,
                    pageable = pageable,
                )
            }.getOrNull() ?: emptyList()
        if (eligible.isEmpty()) return 0

        var count = 0
        for (pos in eligible) {
            if (isShuttingDown) break
            if (queuedPositions.add(pos.id)) {
                if (precomputeQueue.offer(pos.id)) {
                    count++
                } else {
                    queuedPositions.remove(pos.id)
                    break
                }
            }
        }
        if (count > 0) {
            recoveredPositionsCount.addAndGet(count.toLong())
            logger.info("Recovered {} eligible positions into precompute queue for config {}", count, defaultConfigHash)
        }
        return count
    }

    /**
     * Runs [recoverEligiblePositions] every `chessprobe.continuation.recovery.interval-ms` (default 30 s);
     * errors are logged, never thrown.
     */
    @Scheduled(
        fixedDelayString = "\${chessprobe.continuation.recovery.interval-ms:30000}",
        initialDelayString = "\${chessprobe.continuation.recovery.initial-delay-ms:10000}",
    )
    fun scheduledRecoverySweep() {
        try {
            recoverEligiblePositions(batchSize = 100)
        } catch (e: Exception) {
            logger.error("Error during scheduled continuation recovery sweep", e)
        }
    }

    private fun processPrecomputeQueue() {
        while (!Thread.currentThread().isInterrupted && !isShuttingDown) {
            try {
                processSingleQueueItem()
            } catch (e: InterruptedException) {
                logger.info("Precompute worker interrupted, shutting down", e)
                Thread.currentThread().interrupt()
                break
            } catch (e: Exception) {
                logger.error("Error processing precompute queue item", e)
            }
        }
    }

    private fun processSingleQueueItem() {
        workerIdle = true
        val positionId =
            try {
                precomputeQueue.poll(2, TimeUnit.SECONDS)
            } finally {
                workerIdle = false
            }
        if (positionId != null) {
            try {
                awaitIdleEngine()
                val position = if (isShuttingDown) null else positionRepository.findById(positionId).orElse(null)
                if (position != null) {
                    getOrComputeContinuation(position)
                }
            } finally {
                queuedPositions.remove(positionId)
            }
        } else {
            recoverEligiblePositions(batchSize = 100)
        }
    }

    /**
     * Blocks while an engine permit is held elsewhere (see [SimilarityConcurrencyManager.isIdle]) or until shutdown.
     * Counts as idle for [destroy], whose interrupt ends the wait with an [InterruptedException].
     */
    private fun awaitIdleEngine() {
        val gate = concurrencyManager ?: return
        workerIdle = true
        try {
            while (!gate.isIdle() && !isShuttingDown) Thread.sleep(YIELD_POLL_MS)
        } finally {
            workerIdle = false
        }
    }

    /**
     * Plays [nominalMoves] (UCI or SAN, see `resolveLegalMove`) from [rootFen], then resolves the forcing
     * continuation from the resulting position with a bounded Stockfish search.
     *
     * If the nominal line ends in mate, stalemate or a draw no engine search runs and the result is
     * RESOLVED_TERMINAL. Engine timeouts and errors do not throw; they surface as OPERATIONAL_FAILURE. When
     * [quiescenceReader] is given, no subprocess is started and commands go to [quiescenceSendCommand]
     * (test seam). Blocks on the engine.
     *
     * @throws IllegalArgumentException if a nominal move is illegal or ambiguous in its position.
     */
    fun resolveTacticalContinuation(
        rootFen: String,
        nominalMoves: List<String>,
        achievedDepth: Int,
        quiescenceOptions: QuiescenceOptions = precomputeOptions,
        quiescenceReader: BufferedReader? = null,
        quiescenceSendCommand: (String) -> Unit = {},
    ): TacticalContinuation {
        val board = Board()
        board.loadFromFen(rootFen)
        val uciNominalMoves =
            nominalMoves.map { notation ->
                val move = resolveLegalMove(board, notation)
                board.doMove(move)
                move.toString()
            }
        val postNominalFen = board.fen

        if (board.isMated || board.isDraw || board.isStaleMate) {
            return TacticalContinuation(
                achievedDepth = achievedDepth,
                nominalMoves = uciNominalMoves,
                continuationMoves = emptyList(),
                resolvedMoves = uciNominalMoves,
                terminalFen = postNominalFen,
                terminationReason = TerminationReason.TERMINAL,
                resolutionStatus = TacticalResolutionStatus.RESOLVED_TERMINAL,
            )
        }

        val qResult = executeQuiescence(postNominalFen, quiescenceOptions, quiescenceReader, quiescenceSendCommand)
        val resolutionStatus = mapTerminationReason(qResult.terminationReason)

        return TacticalContinuation(
            achievedDepth = achievedDepth,
            nominalMoves = uciNominalMoves,
            continuationMoves = qResult.moves,
            resolvedMoves = uciNominalMoves + qResult.moves,
            terminalFen = qResult.terminalFen,
            terminationReason = qResult.terminationReason,
            resolutionStatus = resolutionStatus,
        )
    }

    /**
     * Resolves a nominal PV move given in either UCI (`g1f3`, `e7e8q`) or SAN to a legal move in the
     * current position. SAN is matched structurally rather than by string, so common variants are
     * accepted: `0-0` castling, `e8Q`/`e8=q`/`e8(Q)` promotions, `e.p.` suffixes, check and
     * evaluation annotations, and over-disambiguated moves (`Ngf3`). Ambiguous SAN is rejected.
     */
    private fun resolveLegalMove(
        board: Board,
        notation: String,
    ): Move {
        val legalMoves = board.legalMoves()
        legalMoves.find { it.toString() == notation.trim().lowercase() }?.let { return it }
        val candidates = parseSan(notation)?.let { san -> legalMoves.filter { san.matches(board, it) } }.orEmpty()
        return candidates.singleOrNull()
            ?: throw IllegalArgumentException("Illegal nominal PV move '$notation' for FEN ${board.fen}")
    }

    private fun parseSan(notation: String): SanMove? {
        val cleaned =
            notation
                .trim()
                .removeSuffix("e.p.")
                .trim()
                .trimEnd('+', '#', '!', '?')
        return when (cleaned.replace('0', 'O')) {
            "O-O" -> SanMove.castle(kingside = true)
            "O-O-O" -> SanMove.castle(kingside = false)
            else -> SAN_PATTERN.matchEntire(cleaned)?.let(SanMove::fromMatch)
        }
    }

    private fun executeQuiescence(
        fen: String,
        options: QuiescenceOptions,
        reader: BufferedReader?,
        sendCommand: (String) -> Unit,
    ): PvContinuationResult =
        if (reader != null) {
            stockfishService.resolveForcingPvContinuation(
                fen = fen,
                options = options,
                reader = reader,
                sendCommand = sendCommand,
            )
        } else {
            stockfishService.resolveForcingPvContinuation(
                fen = fen,
                options = options,
            )
        }

    private fun mapTerminationReason(reason: TerminationReason): TacticalResolutionStatus =
        when (reason) {
            TerminationReason.QUIET_STOP -> TacticalResolutionStatus.RESOLVED_QUIET
            TerminationReason.TERMINAL -> TacticalResolutionStatus.RESOLVED_TERMINAL
            TerminationReason.PV_EXHAUSTED,
            TerminationReason.PLY_LIMIT,
            TerminationReason.NODE_LIMIT,
            -> TacticalResolutionStatus.INCOMPLETE_LIMIT
            TerminationReason.TIMEOUT,
            TerminationReason.ENGINE_ERROR,
            -> TacticalResolutionStatus.OPERATIONAL_FAILURE
        }

    /**
     * Runs a single-line nominal Stockfish search on [rootFen] to [targetDepth] (time budget four times the
     * quiescence timeout), then resolves its forcing continuation. Blocks on the engine.
     *
     * @throws NominalSearchAbortedException (an [IllegalStateException]) if the nominal search does not reach
     * [targetDepth], including on engine failure or timeout.
     */
    fun resolveTacticalContinuation(
        rootFen: String,
        targetDepth: Int = 10,
        quiescenceOptions: QuiescenceOptions = precomputeOptions,
    ): TacticalContinuation {
        val budgetMs = quiescenceOptions.timeoutMs * 4
        val startedNanos = System.nanoTime()
        val nominal = stockfishService.analyzeFullPv(rootFen, targetDepth, budgetMs)
        if (nominal.achievedDepth < targetDepth) {
            val usedBudget = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - startedNanos) >= budgetMs
            throw NominalSearchAbortedException(
                if (usedBudget) TerminationReason.TIMEOUT else TerminationReason.ENGINE_ERROR,
                "Nominal search aborted: achievedDepth=${nominal.achievedDepth} < targetDepth=$targetDepth (budget ${budgetMs}ms)",
            )
        }
        return resolveTacticalContinuation(
            rootFen = rootFen,
            nominalMoves = nominal.moves,
            achievedDepth = nominal.achievedDepth,
            quiescenceOptions = quiescenceOptions,
        )
    }

    /**
     * Not `@Transactional`: the Stockfish searches below run for seconds and must not hold a
     * database connection. Each repository write runs in its own short [writeTransaction]
     * transaction, which also works when the background worker self-invokes this method
     * (self-invocation bypasses Spring's `@Transactional` proxy).
     */
    fun getOrComputeContinuation(
        position: Position,
        configHash: String = defaultConfigHash,
    ): PositionContinuationArtifact {
        val existing = artifactRepository.findByPositionIdAndConfigHash(position.id, configHash)
        if (existing != null && existing.status == PositionContinuationStatus.COMPLETED) {
            return existing
        }

        val artifactId = existing?.id ?: UUID.randomUUID()
        val leaseToken = UUID.randomUUID().toString()
        val now = Instant.now()
        val leaseExpiresAt = now.plusSeconds(LEASE_DURATION_SECONDS)

        val claimed =
            inTransaction {
                claimOrReclaim(existing, artifactId, position.id, configHash, leaseToken, leaseExpiresAt, now)
            }
        if (!claimed) {
            return artifactRepository.findByPositionIdAndConfigHash(position.id, configHash)
                ?: PositionContinuationArtifact(
                    id = artifactId,
                    positionId = position.id,
                    configHash = configHash,
                    status = PositionContinuationStatus.PENDING,
                )
        }

        val targetId = artifactRepository.findByPositionIdAndConfigHash(position.id, configHash)?.id ?: artifactId
        return executeAndPersistContinuation(position, targetId, leaseToken, configHash)
    }

    /**
     * Computes the continuation of [position] for a search that cannot use what is stored, under the row's lease, and
     * saves it. Unlike the background path it also takes a finished but unresolved row and one out of retries (see
     * `claimForQuery`). [requestedAt] is when the search began. Not `@Transactional`; blocks on the engine.
     */
    fun resolveForQuery(
        position: Position,
        requestedAt: Instant,
        configHash: String = defaultConfigHash,
    ): QueryResolveOutcome {
        val leaseToken = UUID.randomUUID().toString()
        val now = Instant.now()
        val leaseExpiresAt = now.plusSeconds(LEASE_DURATION_SECONDS)
        val claimed =
            inTransaction {
                artifactRepository.insertPendingIfAbsent(
                    id = UUID.randomUUID(),
                    positionId = position.id,
                    configHash = configHash,
                    leaseToken = leaseToken,
                    leaseExpiresAt = leaseExpiresAt,
                    now = now,
                ) > 0 ||
                    artifactRepository.claimForQuery(position.id, configHash, leaseToken, leaseExpiresAt, requestedAt, now) > 0
            }
        if (!claimed) return QueryResolveOutcome.Held

        val row = requireNotNull(artifactRepository.findState(position.id, configHash)) { "Claimed artifact is missing" }
        val continuation =
            try {
                resolveTacticalContinuation(rootFen = position.fen, targetDepth = 10, quiescenceOptions = precomputeOptions)
            } catch (e: Exception) {
                logger.warn("Failed to compute the query continuation for position {}", position.id, e)
                null
            }
        val usable = continuation?.takeIf { it.resolutionStatus != TacticalResolutionStatus.OPERATIONAL_FAILURE }
        inTransaction {
            when {
                usable != null -> complete(row.id, leaseToken, PositionContinuationStatus.COMPLETED, usable)
                // A finished row is never downgraded by a failed search.
                row.status == PositionContinuationStatus.COMPLETED -> artifactRepository.releaseLease(row.id, leaseToken, Instant.now())
                else ->
                    artifactRepository.failLeasedArtifact(
                        id = row.id,
                        leaseToken = leaseToken,
                        status = PositionContinuationStatus.FAILED,
                        resolutionStatus = TacticalResolutionStatus.OPERATIONAL_FAILURE,
                        terminationReason = continuation?.terminationReason,
                        errorMessage = "Query-time resolution failed",
                        now = Instant.now(),
                    )
            }
        }
        return QueryResolveOutcome.Ran(usable)
    }

    private fun complete(
        id: UUID,
        leaseToken: String,
        status: PositionContinuationStatus,
        continuation: TacticalContinuation,
    ): Int =
        artifactRepository.completeLeasedArtifact(
            id = id,
            leaseToken = leaseToken,
            status = status,
            resolutionStatus = continuation.resolutionStatus,
            achievedDepth = continuation.achievedDepth,
            nominalMoves = continuation.nominalMoves.joinToString(" "),
            continuationMoves = continuation.continuationMoves.joinToString(" "),
            resolvedMoves = continuation.resolvedMoves.joinToString(" "),
            terminalFen = continuation.terminalFen,
            terminationReason = continuation.terminationReason,
            now = Instant.now(),
        )

    private fun claimOrReclaim(
        existing: PositionContinuationArtifact?,
        artifactId: UUID,
        positionId: UUID,
        configHash: String,
        leaseToken: String,
        leaseExpiresAt: Instant,
        now: Instant,
    ): Boolean =
        if (existing == null) {
            artifactRepository.insertPendingIfAbsent(
                id = artifactId,
                positionId = positionId,
                configHash = configHash,
                leaseToken = leaseToken,
                leaseExpiresAt = leaseExpiresAt,
                now = now,
            ) > 0
        } else {
            artifactRepository.reclaimStaleOrFailed(
                positionId = positionId,
                configHash = configHash,
                leaseToken = leaseToken,
                leaseExpiresAt = leaseExpiresAt,
                maxRetries = MAX_RETRIES,
                now = now,
            ) > 0
        }

    private fun executeAndPersistContinuation(
        position: Position,
        targetId: UUID,
        leaseToken: String,
        configHash: String,
    ): PositionContinuationArtifact =
        try {
            val continuation =
                resolveTacticalContinuation(
                    rootFen = position.fen,
                    targetDepth = 10,
                    quiescenceOptions = precomputeOptions,
                )

            val status =
                if (continuation.resolutionStatus == TacticalResolutionStatus.OPERATIONAL_FAILURE) {
                    logger.warn("Continuation for position {} failed: {}", position.id, continuation.terminationReason)
                    PositionContinuationStatus.FAILED
                } else {
                    PositionContinuationStatus.COMPLETED
                }

            inTransaction { complete(targetId, leaseToken, status, continuation) }
            artifactRepository.findByPositionIdAndConfigHash(position.id, configHash)
                ?: error("Artifact missing after completeLeasedArtifact")
        } catch (e: Exception) {
            logger.warn("Failed to compute dynamic continuation for position {}", position.id, e)
            inTransaction {
                artifactRepository.failLeasedArtifact(
                    id = targetId,
                    leaseToken = leaseToken,
                    status = PositionContinuationStatus.FAILED,
                    resolutionStatus = TacticalResolutionStatus.OPERATIONAL_FAILURE,
                    terminationReason = (e as? NominalSearchAbortedException)?.terminationReason,
                    errorMessage = e.message?.take(500),
                    now = Instant.now(),
                )
            }
            artifactRepository.findByPositionIdAndConfigHash(position.id, configHash)
                ?: error("Artifact missing after failLeasedArtifact")
        }

    private fun <T> inTransaction(block: () -> T): T = writeTransaction.execute { block() } ?: error("Transaction callback returned null")

    /**
     * Returns an artifact for every position: COMPLETED ones from the cache, the rest computed synchronously
     * one at a time via [getOrComputeContinuation] (blocking engine work and DB writes).
     *
     * Entries for computed positions may be PENDING (another worker holds the lease) or FAILED. A seeded PENDING
     * row without a lease is claimed and computed here like any other missing one.
     */
    fun evaluateBatch(
        positions: List<Position>,
        configHash: String = defaultConfigHash,
    ): Map<UUID, PositionContinuationArtifact> {
        if (positions.isEmpty()) return emptyMap()

        val positionIds = positions.map { it.id }.toSet()
        val cached =
            artifactRepository
                .findByPositionIdInAndConfigHash(positionIds, configHash)
                .filter { it.status == PositionContinuationStatus.COMPLETED }
                .associateBy { it.positionId }

        val resultMap = cached.toMutableMap()
        val remaining = positions.filter { !cached.containsKey(it.id) }

        for (pos in remaining) {
            val artifact = getOrComputeContinuation(pos, configHash)
            resultMap[pos.id] = artifact
        }

        return resultMap
    }

    /**
     * Lease and retry limits for continuation artifacts, and the configuration-hash inputs that decide when a stored
     * artifact is still reusable.
     */
    companion object {
        /** How long a claimed artifact stays leased before another worker may reclaim it. */
        const val LEASE_DURATION_SECONDS = 60L

        /** Reclaims allowed per artifact; after this many, a stale or failed artifact is no longer retried. */
        const val MAX_RETRIES = 3

        private const val YIELD_POLL_MS = 250L

        private val SAN_PATTERN = Regex("^([KQRBN])?([a-h])?([1-8])?x?([a-h][1-8])(?:=?\\(?([QRBNqrbn])\\)?)?$")

        /**
         * Default wall-clock allowance, in milliseconds, for one precompute quiescence search (the nominal search gets
         * four times it). Generous on purpose: a slow host spends most of it starting the engine, and a search that
         * finishes early costs nothing extra. Overridden by `chessprobe.continuation.precompute-timeout-ms`.
         */
        const val DEFAULT_PRECOMPUTE_TIMEOUT_MS = 5000L

        /** One nominal search (4x) plus one quiescence search (1x) must fit in a single lease, with one more allowance for engine start-up. */
        private const val ALLOWANCE_LEASE_FACTOR = 6

        /** Quiescence limits used for precompute with [timeoutMs] as the allowance; the rest matches [computeConfigHash]. */
        fun defaultQuiescenceOptions(timeoutMs: Long = DEFAULT_PRECOMPUTE_TIMEOUT_MS): QuiescenceOptions =
            QuiescenceOptions(
                maxDepth = 8,
                maxNodes = 5000L,
                timeoutMs = timeoutMs,
                maxPlies = 10,
            )

        /**
         * Hex SHA-256 over every input that changes a continuation result (engine binary digest, UCI options,
         * search limits, canonicalisation and feature versions). Changing any input yields a new hash, so
         * artifacts computed under old settings are ignored rather than reused.
         */
        fun computeConfigHash(
            engineDigest: String = StockfishService.computeFallbackDigest("stockfish"),
            threads: Int = StockfishService.UCI_THREADS,
            hashMb: Int = StockfishService.UCI_HASH_MB,
            ponder: Boolean = StockfishService.UCI_PONDER,
            nominalDepth: Int = 10,
            multiPv: Int = 1,
            quiescenceDepth: Int = 8,
            quiescenceNodes: Long = 5000L,
            quiescenceTimeoutMs: Long = DEFAULT_PRECOMPUTE_TIMEOUT_MS,
            quiescenceMaxPlies: Int = 10,
            canonicalizationVersion: String = "fen-v1",
            featureVersion: String = "tactical-v1",
        ): String {
            val raw =
                "stockfish|bin:$engineDigest|threads:$threads|hash:$hashMb|ponder:$ponder|" +
                    "d:$nominalDepth|mpv:$multiPv|qd:$quiescenceDepth|" +
                    "qn:$quiescenceNodes|qt:$quiescenceTimeoutMs|qp:$quiescenceMaxPlies|" +
                    "canon:$canonicalizationVersion|feat:$featureVersion"
            val digest = MessageDigest.getInstance("SHA-256").digest(raw.toByteArray())
            return digest.joinToString("") { "%02x".format(it) }
        }
    }
}

/** A parsed SAN move: the constraints a legal move must satisfy to match it. */
private data class SanMove(
    val pieceType: PieceType,
    val fromFile: Char? = null,
    val fromRank: Char? = null,
    val toSquare: String? = null,
    val toFiles: Set<Char> = emptySet(),
    val promotion: PieceType? = null,
) {
    fun matches(
        board: Board,
        move: Move,
    ): Boolean {
        val from = move.from.name.lowercase()
        val to = move.to.name.lowercase()
        val movePromotion = if (move.promotion == Piece.NONE) null else move.promotion.pieceType
        return board.getPiece(move.from).pieceType == pieceType &&
            (fromFile == null || from[0] == fromFile) &&
            (fromRank == null || from[1] == fromRank) &&
            (toSquare == null || to == toSquare) &&
            (toFiles.isEmpty() || (from[0] == 'e' && to[0] in toFiles)) &&
            movePromotion == promotion
    }

    companion object {
        private val PIECES =
            mapOf('K' to PieceType.KING, 'Q' to PieceType.QUEEN, 'R' to PieceType.ROOK, 'B' to PieceType.BISHOP, 'N' to PieceType.KNIGHT)

        fun castle(kingside: Boolean) = SanMove(pieceType = PieceType.KING, toFiles = setOf(if (kingside) 'g' else 'c'))

        fun fromMatch(match: MatchResult): SanMove {
            val (piece, file, rank, square, promotion) = match.destructured
            return SanMove(
                pieceType = piece.firstOrNull()?.let { PIECES.getValue(it) } ?: PieceType.PAWN,
                fromFile = file.firstOrNull(),
                fromRank = rank.firstOrNull(),
                toSquare = square,
                promotion = promotion.firstOrNull()?.let { PIECES.getValue(it.uppercaseChar()) },
            )
        }
    }
}
