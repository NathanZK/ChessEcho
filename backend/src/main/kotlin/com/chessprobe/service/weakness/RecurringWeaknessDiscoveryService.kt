package com.chessprobe.service.weakness

import com.chessprobe.domain.ChessAccount
import com.chessprobe.domain.CommunityPatternClassification
import com.chessprobe.domain.DecisionSeverity
import com.chessprobe.domain.DiscoveryJobStatus
import com.chessprobe.domain.DiscoveryStage
import com.chessprobe.domain.EngineAnalysis
import com.chessprobe.domain.EvaluationLossSeverity
import com.chessprobe.domain.PositionOccurrence
import com.chessprobe.domain.TimeControl
import com.chessprobe.domain.clustering.ClusterType
import com.chessprobe.domain.clustering.PositionCluster
import com.chessprobe.domain.clustering.PositionClusterSnapshot
import com.chessprobe.domain.clustering.PositionClusterSnapshotStatus
import com.chessprobe.dto.AcceptableMove
import com.chessprobe.dto.ClusterMemberPositionDto
import com.chessprobe.dto.ClusterMemberPositionsResponse
import com.chessprobe.dto.RecurringDiscoveryJobResponse
import com.chessprobe.dto.RecurringDiscoveryRequest
import com.chessprobe.dto.RecurringWeaknessResponse
import com.chessprobe.repository.EngineAnalysisRepository
import com.chessprobe.repository.PositionOccurrenceRepository
import com.chessprobe.repository.clustering.PositionClusterAssignmentRepository
import com.chessprobe.repository.clustering.PositionClusterRepository
import com.chessprobe.repository.clustering.PositionClusterSnapshotRepository
import com.chessprobe.service.DecisionTimingPolicy
import com.chessprobe.service.EvaluationLossPolicy
import com.chessprobe.service.ForbiddenAccountException
import com.chessprobe.service.ObjectiveEvidenceState
import com.chessprobe.service.WeaknessPriorityPolicy
import com.chessprobe.service.auth.UnauthenticatedException
import com.chessprobe.service.clustering.CommunityWeaknessProfile
import com.chessprobe.service.clustering.CommunityWeaknessService
import com.chessprobe.service.clustering.PositionClusteringService
import com.chessprobe.service.similarity.SimilarityConcurrencyManager
import org.slf4j.LoggerFactory
import org.springframework.http.HttpStatus
import org.springframework.stereotype.Service
import org.springframework.web.server.ResponseStatusException
import java.security.MessageDigest
import java.security.SecureRandom
import java.time.Instant
import java.util.Base64
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Mutable, in-memory state of one discovery job, shared between the request thread and the pipeline worker.
 *
 * Status changes happen under `synchronized(this)`; once the status is terminal it never changes again.
 * [toString] redacts [guestAccessToken].
 */
data class DiscoveryJobState(
    /** Key for status and cancel requests; also the key of the in-memory job registry. */
    val jobId: UUID,
    /** Chess account the job analyses; at most one non-terminal job per account. */
    val accountId: UUID,
    /** App user who started the job; null for guest-initiated jobs. Immutable, like import job initiators. */
    val initiatorUserId: UUID? = null,
    /** Secret returned only to the guest who started the job; null for authenticated jobs. */
    val guestAccessToken: String? = null,
    /** Lifecycle status; see [DiscoveryJobStatus.canTransitionTo]. */
    @Volatile var status: DiscoveryJobStatus = DiscoveryJobStatus.QUEUED,
    /** Pipeline step currently running, or the terminal stage. */
    @Volatile var stage: DiscoveryStage = DiscoveryStage.INITIALIZING,
    /** Progress in 0..100; never decreases. */
    @Volatile var progressPercent: Int = 0,
    /** Failure reason; set only when the job FAILED. */
    @Volatile var errorMessage: String? = null,
    /** Set on a COMPLETED job whose results are partial (some cluster types failed or were unavailable). */
    @Volatile var warningMessage: String? = null,
    /** Set by cancellation; the pipeline checks it between steps and stops without overwriting the state. */
    val cancellationRequested: AtomicBoolean = AtomicBoolean(false),
    /** Released once when the job reaches a terminal status (see `awaitJobCompletion`). */
    val completionLatch: CountDownLatch = CountDownLatch(1),
    /** Creation time; never changes, unlike [updatedAt]. */
    val createdAt: Instant = Instant.now(),
    /** Last status, stage or progress change. */
    @Volatile var updatedAt: Instant = Instant.now(),
) {
    override fun toString(): String =
        "DiscoveryJobState(jobId=$jobId, accountId=$accountId, initiatorUserId=$initiatorUserId, " +
            "guestAccessToken=${if (guestAccessToken == null) "null" else "[REDACTED]"}, status=$status, stage=$stage, " +
            "progressPercent=$progressPercent)"
}

private sealed class SnapshotGenerationResult {
    data class Success(
        val snapshot: PositionClusterSnapshot,
    ) : SnapshotGenerationResult()

    data object Unavailable : SnapshotGenerationResult()

    data class Failed(
        val exception: Exception,
    ) : SnapshotGenerationResult()
}

private data class ResolvedSnapshotsResult(
    val snapshots: List<PositionClusterSnapshot>,
    val onDemandRan: Boolean,
    val failedTypes: List<Pair<ClusterType, Exception>>,
    val unavailableTypes: List<ClusterType>,
)

/**
 * Runs asynchronous recurring-weakness discovery jobs: resolves (or generates on demand) the account's ACTIVE
 * cluster snapshots, profiles each community and ranks the recurring ones.
 *
 * Jobs, the per-account active-job lock and the latest results are held in memory only and are lost on
 * restart. Pipelines run on [executor]; per-cluster evaluation is throttled by [SimilarityConcurrencyManager].
 */
@Service
class RecurringWeaknessDiscoveryService(
    private val occurrenceRepository: PositionOccurrenceRepository,
    private val engineAnalysisRepository: EngineAnalysisRepository,
    private val snapshotRepository: PositionClusterSnapshotRepository,
    private val clusterRepository: PositionClusterRepository,
    private val assignmentRepository: PositionClusterAssignmentRepository,
    private val communityWeaknessService: CommunityWeaknessService,
    private val concurrencyManager: SimilarityConcurrencyManager,
    private val clusteringService: PositionClusteringService? = null,
    private val weaknessPriorityPolicy: WeaknessPriorityPolicy? = null,
    private val decisionTimingPolicy: DecisionTimingPolicy = DecisionTimingPolicy(),
    private val executor: ExecutorService = Executors.newCachedThreadPool(),
) {
    private val jobs = ConcurrentHashMap<UUID, DiscoveryJobState>()
    private val activeAccountJobs = ConcurrentHashMap<UUID, UUID>()
    private val cachedWeaknesses = ConcurrentHashMap<Pair<UUID, ClusterType>, List<RecurringWeaknessResponse>>()

    /**
     * Validates [request], registers a QUEUED job and starts its pipeline asynchronously; returns immediately.
     *
     * Jobs without [initiatorUserId] (guests) get a fresh access token, returned only in this response. A
     * signed-in caller pre-empts (cancels) an active guest-started job for the same account.
     *
     * @throws IllegalArgumentException if [request] fails validation.
     * @throws DiscoveryJobConflictException if another non-terminal job for the account cannot be pre-empted.
     */
    fun triggerDiscovery(
        account: ChessAccount,
        request: RecurringDiscoveryRequest,
        initiatorUserId: UUID? = null,
    ): RecurringDiscoveryJobResponse {
        request.validate()

        val jobId = UUID.randomUUID()
        val jobState =
            DiscoveryJobState(
                jobId = jobId,
                accountId = account.id,
                initiatorUserId = initiatorUserId,
                guestAccessToken = if (initiatorUserId == null) newGuestAccessToken() else null,
            )

        synchronized(activeAccountJobs) {
            val existingJobId = activeAccountJobs[account.id]
            if (existingJobId != null) {
                val existing = jobs[existingJobId]
                if (existing != null && !existing.status.isTerminal()) {
                    // A signed-in caller reaching here already owns the account (resolvePrivateRead), so a
                    // guest-started job must not lock them out (#832): it is pre-empted instead.
                    if (initiatorUserId != null && existing.initiatorUserId == null) {
                        markCancelled(existing)
                    } else {
                        throw DiscoveryJobConflictException("An active discovery job is already in progress for account ${account.id}")
                    }
                }
            }
            jobs[jobId] = jobState
            activeAccountJobs[account.id] = jobId
        }
        val initialResponse = toResponse(jobState, includeGuestAccessToken = true)

        executor.submit { runPipeline(jobState, account, request) }
        return initialResponse
    }

    /** Unauthorized read for in-module tests only; HTTP callers go through [getAuthorizedJob]. */
    internal fun getJob(jobId: UUID): RecurringDiscoveryJobResponse? = jobs[jobId]?.let { toResponse(it) }

    /**
     * Returns the job if the caller may observe it:
     * - the guest holding the job's access token;
     * - the signed-in user who started it (initiator-only, matching import jobs);
     * - for guest-started jobs only, a signed-in user connected to the job's account
     *   ([ownsAccount]), so a guest cannot lock the real owner out.
     */
    fun getAuthorizedJob(
        jobId: UUID,
        principalUserId: UUID?,
        guestAccessToken: String?,
        ownsAccount: (UUID) -> Boolean = { false },
    ): RecurringDiscoveryJobResponse {
        val jobState = findAuthorizedJob(jobId, principalUserId, guestAccessToken, ownsAccount)
        return toResponse(jobState)
    }

    /** Cancels the job if the caller may control it; same access rule as [getAuthorizedJob]. */
    fun cancelAuthorizedJob(
        jobId: UUID,
        principalUserId: UUID?,
        guestAccessToken: String?,
        ownsAccount: (UUID) -> Boolean = { false },
    ): RecurringDiscoveryJobResponse {
        val jobState = findAuthorizedJob(jobId, principalUserId, guestAccessToken, ownsAccount)
        return cancel(jobState)
    }

    private fun findAuthorizedJob(
        jobId: UUID,
        principalUserId: UUID?,
        guestAccessToken: String?,
        ownsAccount: (UUID) -> Boolean,
    ): DiscoveryJobState {
        val jobState = jobs[jobId]
        if (jobState == null) {
            // Without a session, a missing job looks exactly like a wrong token: no existence oracle.
            if (principalUserId == null) throw UnauthenticatedException(JOB_ACCESS_DENIED)
            throw NoSuchElementException("Job $jobId not found")
        }
        authorizeJobAccess(jobState, principalUserId, guestAccessToken, ownsAccount)
        return jobState
    }

    /** Unauthorized cancel for in-module tests only; HTTP callers go through [cancelAuthorizedJob]. */
    internal fun cancelJob(
        jobId: UUID,
        account: ChessAccount,
    ): RecurringDiscoveryJobResponse {
        val jobState = jobs[jobId] ?: throw NoSuchElementException("Job $jobId not found")
        if (jobState.accountId != account.id) {
            throw ForbiddenAccountException("Job does not belong to account ${account.id}")
        }
        return cancel(jobState)
    }

    /** A cancel that loses the race to a terminal state is a no-op that reports that state (#828). */
    private fun cancel(jobState: DiscoveryJobState): RecurringDiscoveryJobResponse {
        markCancelled(jobState)
        return toResponse(jobState)
    }

    /** Marks the job cancelled unless it has already reached a terminal state. */
    private fun markCancelled(jobState: DiscoveryJobState) {
        synchronized(jobState) {
            if (jobState.status.isTerminal()) return

            jobState.cancellationRequested.set(true)
            jobState.status = DiscoveryJobStatus.CANCELLED
            jobState.stage = DiscoveryStage.CANCELLED
            jobState.updatedAt = Instant.now()
            activeAccountJobs.remove(jobState.accountId, jobState.jobId)
            jobState.completionLatch.countDown()
        }
    }

    /**
     * Results of the account's last completed job, from the in-memory cache, ranked by recommendation priority
     * within each cluster type.
     *
     * With a null [clusterType], the per-type lists are concatenated. Empty when no job has completed since
     * startup or the last [clearCache].
     */
    fun getLatestRecurringWeaknesses(
        account: ChessAccount,
        clusterType: ClusterType? = null,
    ): List<RecurringWeaknessResponse> =
        if (clusterType != null) {
            cachedWeaknesses[account.id to clusterType].orEmpty()
        } else {
            cachedWeaknesses.filterKeys { it.first == account.id }.values.flatten()
        }

    /**
     * Drops cached results for every cluster type of the account. Called when a new clustering snapshot is
     * promoted and after import derived processing changes the account's games.
     */
    fun clearCache(accountId: UUID) {
        cachedWeaknesses.keys.removeIf { it.first == accountId }
    }

    /** Account owning the cluster's snapshot, or null if the cluster or snapshot does not exist. */
    fun getClusterAccountId(clusterId: UUID): UUID? {
        val cluster = clusterRepository.findById(clusterId).orElse(null) ?: return null
        val snapshot = snapshotRepository.findById(cluster.snapshotId).orElse(null) ?: return null
        return snapshot.accountId
    }

    /**
     * Pages through the account's occurrences of the cluster's ASSIGNED positions, with engine-derived target
     * move, acceptable moves (eval loss <= 0.80 pawns), mistake and decision-time severity.
     *
     * [page] is 0-based. With [playableOnly], occurrences whose position has no engine best move are skipped.
     *
     * @throws ResponseStatusException 404 if the cluster or snapshot is missing or belongs to another account.
     */
    fun getClusterPositions(
        clusterId: UUID,
        account: ChessAccount,
        page: Int = 0,
        size: Int = 20,
        playableOnly: Boolean = false,
    ): ClusterMemberPositionsResponse {
        val cluster =
            clusterRepository.findById(clusterId).orElse(null)
                ?: throw ResponseStatusException(HttpStatus.NOT_FOUND, "Cluster $clusterId not found")
        val snapshot =
            snapshotRepository.findById(cluster.snapshotId).orElse(null)
                ?: throw ResponseStatusException(HttpStatus.NOT_FOUND, "Cluster snapshot not found")

        if (snapshot.accountId != account.id) {
            throw ResponseStatusException(HttpStatus.NOT_FOUND, "Cluster $clusterId not found for account ${account.id}")
        }

        val assignments = assignmentRepository.findByClusterId(clusterId)
        val positionIds = assignments.map { it.positionId }.distinct()
        if (positionIds.isEmpty()) {
            return emptyClusterPositionsResponse(page, size)
        }

        val occurrences = occurrenceRepository.findAllByChessAccountIdAndPositionIdIn(account.id, positionIds)
        val analyses =
            engineAnalysisRepository
                .findByPositionIdInWithMoveEvaluations(positionIds.toSet())
                .associateBy { it.position.id }

        val allItems =
            occurrences.mapNotNull { occ ->
                toMemberPositionDto(occ, analyses[occ.position.id], playableOnly)
            }

        return paginatePositions(allItems, page, size)
    }

    private fun toMemberPositionDto(
        occ: PositionOccurrence,
        analysis: EngineAnalysis?,
        playableOnly: Boolean,
    ): ClusterMemberPositionDto? {
        val hasAnalysis = !analysis?.bestMove.isNullOrBlank()
        if (playableOnly && !hasAnalysis) return null

        val moveEval = analysis?.moveEvaluations?.firstOrNull { it.move == occ.movePlayed }
        val evalLoss = moveEval?.evalLossFromBest
        val mistakeSeverity = if (hasAnalysis) EvaluationLossPolicy.classify(evalLoss) else EvaluationLossSeverity.UNEVALUATED
        val acceptableMoves =
            if (hasAnalysis) {
                analysis
                    ?.moveEvaluations
                    ?.filter { (it.evalLossFromBest ?: Double.MAX_VALUE) <= 0.80 }
                    ?.map { AcceptableMove(it.move, it.evalLossFromBest ?: 0.0) }
            } else {
                null
            }

        val timeControlEnum = occ.game.timeControl?.let { TimeControl.fromExternal(it) }
        val decisionSeverity =
            if (occ.decisionTimeMs != null) {
                decisionTimingPolicy.classify(timeControlEnum, occ.decisionTimeMs)
            } else {
                DecisionSeverity.UNKNOWN
            }

        return ClusterMemberPositionDto(
            positionId = occ.position.id,
            fen = occ.position.fen,
            playerColor = occ.playerColor,
            movePlayed = occ.movePlayed,
            targetMove = analysis?.bestMove,
            acceptableMoves = acceptableMoves,
            evalLoss = evalLoss,
            mistakeSeverity = mistakeSeverity,
            decisionTimeMs = occ.decisionTimeMs,
            decisionSeverity = decisionSeverity,
            timeControl = occ.game.timeControl?.uppercase(),
            gameId = occ.game.id,
            platformGameId = occ.game.platformGameId,
            plyNumber = occ.plyNumber,
            moveNumber = (occ.plyNumber + 1) / 2,
        )
    }

    private fun runPipeline(
        jobState: DiscoveryJobState,
        account: ChessAccount,
        request: RecurringDiscoveryRequest,
    ) {
        try {
            if (!transition(jobState, DiscoveryJobStatus.PROCESSING, DiscoveryStage.INITIALIZING, 10)) return
            if (isCancelled(jobState)) return

            val resolved = resolveSnapshots(jobState, account.id, request.clusterType)
            if (isCancelled(jobState)) return

            if (resolved.snapshots.isEmpty()) {
                handleEmptySnapshots(jobState, account.id, resolved, request.clusterType)
                return
            }

            if (!transition(jobState, DiscoveryJobStatus.PROCESSING, DiscoveryStage.INGESTION, if (resolved.onDemandRan) 50 else 30)) return
            if (isCancelled(jobState)) return

            val candidateClusters = loadCandidateClustersForSnapshots(resolved.snapshots)
            if (candidateClusters.isEmpty()) {
                completeJob(jobState, account.id, emptyList(), buildPartialWarning(resolved), request.clusterType)
                return
            }

            processPipelineEvaluation(jobState, account, candidateClusters, request, resolved)
        } catch (e: Exception) {
            failJob(jobState, account.id, e.message ?: "Unknown error")
        }
    }

    private fun handleEmptySnapshots(
        jobState: DiscoveryJobState,
        accountId: UUID,
        resolved: ResolvedSnapshotsResult,
        clusterType: ClusterType? = null,
    ) {
        if (resolved.failedTypes.isNotEmpty()) {
            val reasons = resolved.failedTypes.joinToString("; ") { "${it.first}: ${it.second.message ?: "clustering failed"}" }
            failJob(jobState, accountId, "Clustering generation failed: $reasons")
        } else {
            completeJob(jobState, accountId, emptyList(), null, clusterType)
        }
    }

    private fun loadCandidateClustersForSnapshots(snapshots: List<PositionClusterSnapshot>): List<Pair<PositionCluster, ClusterType>> =
        snapshots.flatMap { snapshot ->
            loadCandidateClusters(snapshot.id).map { cluster -> cluster to snapshot.clusterType }
        }

    private fun processPipelineEvaluation(
        jobState: DiscoveryJobState,
        account: ChessAccount,
        candidateClusters: List<Pair<PositionCluster, ClusterType>>,
        request: RecurringDiscoveryRequest,
        resolved: ResolvedSnapshotsResult,
    ) {
        val results = executeEvaluationAndClustering(jobState, account, candidateClusters, request, resolved.onDemandRan)
        if (results != null && !isCancelled(jobState)) {
            completeJob(jobState, account.id, results, buildPartialWarning(resolved), request.clusterType)
        }
    }

    private fun resolveSnapshots(
        jobState: DiscoveryJobState,
        accountId: UUID,
        requestedType: ClusterType?,
    ): ResolvedSnapshotsResult {
        val targetTypes =
            if (requestedType != null) {
                listOf(requestedType)
            } else {
                listOf(ClusterType.STRUCTURAL, ClusterType.DYNAMIC)
            }

        val snapshots = mutableListOf<PositionClusterSnapshot>()
        val failedTypes = mutableListOf<Pair<ClusterType, Exception>>()
        val unavailableTypes = mutableListOf<ClusterType>()
        var onDemandClusteringRan = false

        for ((index, type) in targetTypes.withIndex()) {
            if (isCancelled(jobState)) break
            val progress = if (index == 0) 15 else 35
            val triggered =
                resolveSnapshotForType(
                    jobState,
                    accountId,
                    type,
                    progress,
                    snapshots,
                    failedTypes,
                    unavailableTypes,
                ) ?: break
            if (triggered) {
                onDemandClusteringRan = true
            }
        }
        return ResolvedSnapshotsResult(snapshots, onDemandClusteringRan, failedTypes, unavailableTypes)
    }

    private fun resolveSnapshotForType(
        jobState: DiscoveryJobState,
        accountId: UUID,
        type: ClusterType,
        progress: Int,
        snapshots: MutableList<PositionClusterSnapshot>,
        failedTypes: MutableList<Pair<ClusterType, Exception>>,
        unavailableTypes: MutableList<ClusterType>,
    ): Boolean? {
        val existing =
            snapshotRepository.findByAccountIdAndClusterTypeAndStatus(
                accountId = accountId,
                clusterType = type,
                status = PositionClusterSnapshotStatus.ACTIVE,
            )
        // An empty snapshot built before any games were imported must not hide later data (#828).
        val isStaleEmpty = existing != null && existing.totalPositions == 0 && occurrenceRepository.countByChessAccountId(accountId) > 0
        if (existing != null && !isStaleEmpty) {
            snapshots.add(existing)
            return false
        }
        if (!transition(jobState, DiscoveryJobStatus.PROCESSING, DiscoveryStage.CLUSTERING, progress)) {
            return null
        }
        collectGeneratedSnapshot(accountId, type, snapshots, failedTypes, unavailableTypes, regenerate = isStaleEmpty)
        return true
    }

    private fun collectGeneratedSnapshot(
        accountId: UUID,
        type: ClusterType,
        snapshots: MutableList<PositionClusterSnapshot>,
        failedTypes: MutableList<Pair<ClusterType, Exception>>,
        unavailableTypes: MutableList<ClusterType>,
        regenerate: Boolean,
    ) {
        when (val result = generateSnapshotSafely(accountId, type, regenerate)) {
            is SnapshotGenerationResult.Success -> snapshots.add(result.snapshot)
            is SnapshotGenerationResult.Failed -> failedTypes.add(type to result.exception)
            is SnapshotGenerationResult.Unavailable -> unavailableTypes.add(type)
        }
    }

    private fun generateSnapshotSafely(
        accountId: UUID,
        type: ClusterType,
        regenerate: Boolean,
    ): SnapshotGenerationResult =
        try {
            val generated =
                if (regenerate) {
                    clusteringService?.generateClusterSnapshot(accountId, type, promoteToActive = true)?.join()
                } else {
                    clusteringService?.getOrGenerateActiveSnapshot(accountId, type)
                }
            if (generated == null) {
                logger.warn("On-demand snapshot generation returned null for account {} and type {}", accountId, type)
                SnapshotGenerationResult.Unavailable
            } else {
                SnapshotGenerationResult.Success(generated)
            }
        } catch (e: Exception) {
            logger.warn("On-demand snapshot generation failed for account {} and type {}", accountId, type, e)
            SnapshotGenerationResult.Failed(e)
        }

    private fun loadCandidateClusters(snapshotId: UUID): List<PositionCluster> =
        clusterRepository
            .findBySnapshotIdOrderByClusterIndexAsc(snapshotId)
            .filter { it.size >= MIN_COMMUNITY_SIZE }

    private fun executeEvaluationAndClustering(
        jobState: DiscoveryJobState,
        account: ChessAccount,
        candidateClusters: List<Pair<PositionCluster, ClusterType>>,
        request: RecurringDiscoveryRequest,
        onDemandRan: Boolean,
    ): List<RecurringWeaknessResponse>? {
        var results: List<RecurringWeaknessResponse>? = null
        val executed =
            executeWithPermitBackoff {
                if (isCancelled(jobState)) return@executeWithPermitBackoff
                transition(jobState, DiscoveryJobStatus.PROCESSING, DiscoveryStage.EVALUATION, if (onDemandRan) 70 else 60)
                val processed = evaluateClusters(jobState, account.id, candidateClusters, request)
                if (!isCancelled(jobState)) {
                    transition(jobState, DiscoveryJobStatus.PROCESSING, DiscoveryStage.PROFILING, if (onDemandRan) 90 else 85)
                    results = sortWeaknesses(processed)
                }
            }

        if (!executed && !isCancelled(jobState)) {
            failJob(jobState, account.id, "CAPACITY_EXCEEDED")
            return null
        }
        return results
    }

    private fun evaluateClusters(
        jobState: DiscoveryJobState,
        accountId: UUID,
        candidateClusters: List<Pair<PositionCluster, ClusterType>>,
        request: RecurringDiscoveryRequest,
    ): List<RecurringWeaknessResponse> {
        val recurringResults = mutableListOf<RecurringWeaknessResponse>()
        for ((cluster, clusterType) in candidateClusters) {
            if (isCancelled(jobState)) break
            processCluster(cluster, clusterType, accountId, request)?.let { recurringResults.add(it) }
        }
        return recurringResults
    }

    private fun sortWeaknesses(results: List<RecurringWeaknessResponse>): List<RecurringWeaknessResponse> =
        results.sortedWith(
            compareByDescending<RecurringWeaknessResponse> { it.recommendationPriority }
                .thenByDescending { it.mistakeCount }
                .thenByDescending { it.memberPositionCount }
                .thenBy { it.clusterId },
        )

    private fun processCluster(
        cluster: PositionCluster,
        clusterType: ClusterType,
        accountId: UUID,
        request: RecurringDiscoveryRequest,
    ): RecurringWeaknessResponse? {
        val assignments = assignmentRepository.findByClusterId(cluster.id)
        val positionIds = assignments.map { it.positionId }
        if (positionIds.isEmpty()) return null

        val orderedOccurrences = occurrenceRepository.findAllByChessAccountIdAndPositionIdIn(accountId, positionIds)
        val occurrences =
            orderedOccurrences.filter {
                matchesTimeControl(it, request.timeControls) &&
                    matchesDateRange(it, request.fromDate, request.toDate)
            }
        if (occurrences.isEmpty()) return null

        val evaluations = engineAnalysisRepository.findByPositionIdInWithMoveEvaluations(positionIds.toSet())
        val evalLossMap = mutableMapOf<UUID, Double?>()
        for (occ in occurrences) {
            val analysis = evaluations.firstOrNull { it.position.id == occ.position.id }
            val moveEval = analysis?.moveEvaluations?.firstOrNull { it.move == occ.movePlayed }
            evalLossMap[occ.id] = moveEval?.evalLossFromBest
        }

        val profile = communityWeaknessService.profileCommunity(cluster, occurrences, evalLossMap)
        if (profile == null || profile.classification != CommunityPatternClassification.RECURRING_WEAKNESS) {
            return null
        }

        if (!matchesFilterCriteria(profile, evalLossMap, request)) {
            return null
        }

        // Unfiltered, so the card's position is the first one the evidence list shows (#828).
        val repFen = orderedOccurrences.first().position.fen
        val recommendationPriority = computeRecommendationPriority(profile)

        return toWeaknessResponse(
            profile = profile,
            repFen = repFen,
            clusterType = clusterType,
            recommendationPriority = recommendationPriority,
        )
    }

    private fun computeRecommendationPriority(profile: CommunityWeaknessProfile): Double {
        val objectivePriority = profile.blunderRate
        val decision =
            weaknessPriorityPolicy?.evaluate(
                ObjectiveEvidenceState.INACCURATE,
                objectivePriority,
                null,
            )
        return decision?.recommendationPriority ?: objectivePriority
    }

    private fun executeWithPermitBackoff(action: () -> Unit): Boolean {
        var retries = 0
        while (retries < MAX_PERMIT_RETRIES) {
            val acquired =
                concurrencyManager.withPermitOrFallback(
                    onPermitAcquired = {
                        action()
                        true
                    },
                    onCapacityExceeded = { false },
                )
            if (acquired) return true
            retries++
            try {
                Thread.sleep(BACKOFF_MS)
            } catch (_: InterruptedException) {
                Thread.currentThread().interrupt()
                return false
            }
        }
        return false
    }

    private fun transition(
        jobState: DiscoveryJobState,
        status: DiscoveryJobStatus,
        stage: DiscoveryStage,
        progress: Int,
    ): Boolean =
        synchronized(jobState) {
            if (jobState.status.isTerminal() || isCancelled(jobState)) {
                return@synchronized false
            }
            if (!jobState.status.canTransitionTo(status) && jobState.status != status) {
                return@synchronized false
            }
            jobState.status = status
            jobState.stage = stage
            jobState.progressPercent = maxOf(jobState.progressPercent, progress)
            jobState.updatedAt = Instant.now()
            true
        }

    private fun completeJob(
        jobState: DiscoveryJobState,
        accountId: UUID,
        results: List<RecurringWeaknessResponse>,
        warning: String? = null,
        clusterType: ClusterType? = null,
    ) = synchronized(jobState) {
        if (jobState.status.isTerminal() || isCancelled(jobState)) {
            return@synchronized
        }
        if (clusterType != null) {
            cachedWeaknesses[accountId to clusterType] = results
        } else if (results.isNotEmpty()) {
            results.groupBy { it.clusterType }.forEach { (type, list) ->
                cachedWeaknesses[accountId to type] = list
            }
        } else {
            cachedWeaknesses[accountId to ClusterType.STRUCTURAL] = emptyList()
            cachedWeaknesses[accountId to ClusterType.DYNAMIC] = emptyList()
        }
        jobState.status = DiscoveryJobStatus.COMPLETED
        jobState.stage = DiscoveryStage.COMPLETE
        jobState.progressPercent = 100
        jobState.warningMessage = warning
        jobState.updatedAt = Instant.now()
        activeAccountJobs.remove(accountId, jobState.jobId)
        jobState.completionLatch.countDown()
    }

    private fun failJob(
        jobState: DiscoveryJobState,
        accountId: UUID,
        error: String,
    ) = synchronized(jobState) {
        if (jobState.status.isTerminal() || isCancelled(jobState)) {
            return@synchronized
        }
        jobState.status = DiscoveryJobStatus.FAILED
        jobState.stage = DiscoveryStage.FAILED
        jobState.errorMessage = error
        jobState.updatedAt = Instant.now()
        activeAccountJobs.remove(accountId, jobState.jobId)
        jobState.completionLatch.countDown()
    }

    private fun isCancelled(jobState: DiscoveryJobState): Boolean = jobState.cancellationRequested.get()

    internal fun getJobStateForTesting(jobId: UUID): DiscoveryJobState? = jobs[jobId]

    internal fun tryTransitionForTesting(
        jobState: DiscoveryJobState,
        status: DiscoveryJobStatus,
        stage: DiscoveryStage,
        progress: Int,
    ): Boolean = transition(jobState, status, stage, progress)

    internal fun completeJobForTesting(
        jobState: DiscoveryJobState,
        accountId: UUID,
        results: List<RecurringWeaknessResponse>,
        warning: String? = null,
    ) = completeJob(jobState, accountId, results, warning)

    internal fun failJobForTesting(
        jobState: DiscoveryJobState,
        accountId: UUID,
        error: String,
    ) = failJob(jobState, accountId, error)

    /**
     * Blocks up to [timeoutMs] ms for the job to reach a terminal status. Returns false on timeout or for an
     * unknown job.
     */
    fun awaitJobCompletion(
        jobId: UUID,
        timeoutMs: Long = 5000,
    ): Boolean = jobs[jobId]?.completionLatch?.await(timeoutMs, TimeUnit.MILLISECONDS) ?: false

    internal fun createRunningJob(
        account: ChessAccount,
        initiatorUserId: UUID? = null,
        guestAccessToken: String? = null,
    ): DiscoveryJobState {
        val jobId = UUID.randomUUID()
        val job =
            DiscoveryJobState(
                jobId = jobId,
                accountId = account.id,
                initiatorUserId = initiatorUserId,
                guestAccessToken = guestAccessToken,
                status = DiscoveryJobStatus.PROCESSING,
                stage = DiscoveryStage.EVALUATION,
                progressPercent = 50,
            )
        jobs[jobId] = job
        activeAccountJobs[account.id] = jobId
        return job
    }

    internal fun createTerminalJob(
        account: ChessAccount,
        status: DiscoveryJobStatus,
    ): DiscoveryJobState {
        val jobId = UUID.randomUUID()
        val job =
            DiscoveryJobState(
                jobId = jobId,
                accountId = account.id,
                status = status,
                stage = DiscoveryStage.COMPLETE,
                progressPercent = 100,
            )
        jobs[jobId] = job
        return job
    }

    /** Pipeline tuning: minimum community size, permit retries and backoff (all private). */
    companion object {
        private val logger = LoggerFactory.getLogger(RecurringWeaknessDiscoveryService::class.java)
        private const val MIN_COMMUNITY_SIZE = 10
        private const val MAX_PERMIT_RETRIES = 3
        private const val BACKOFF_MS = 50L
    }
}

private fun emptyClusterPositionsResponse(
    page: Int,
    size: Int,
): ClusterMemberPositionsResponse =
    ClusterMemberPositionsResponse(
        page = page,
        size = size,
        totalElements = 0L,
        totalPages = 0,
        hasNext = false,
        positions = emptyList(),
    )

private fun paginatePositions(
    items: List<ClusterMemberPositionDto>,
    page: Int,
    size: Int,
): ClusterMemberPositionsResponse {
    val totalElements = items.size.toLong()
    val totalPages = if (size == 0) 0 else ((totalElements + size - 1) / size).toInt()
    val fromIndex = (page * size).coerceAtMost(items.size)
    val toIndex = ((page + 1) * size).coerceAtMost(items.size)
    val pagedPositions = if (fromIndex < toIndex) items.subList(fromIndex, toIndex) else emptyList()
    val hasNext = toIndex < items.size

    return ClusterMemberPositionsResponse(
        page = page,
        size = size,
        totalElements = totalElements,
        totalPages = totalPages,
        hasNext = hasNext,
        positions = pagedPositions,
    )
}

private fun matchesFilterCriteria(
    profile: CommunityWeaknessProfile,
    evalLossMap: Map<UUID, Double?>,
    request: RecurringDiscoveryRequest,
): Boolean {
    val severityMatches = request.minMistakeSeverity == null || matchesMinMistakeSeverity(profile, request.minMistakeSeverity)
    val evalLossMatches = request.minEvalLoss == null || matchesMinEvalLoss(evalLossMap, request.minEvalLoss)
    return severityMatches && evalLossMatches
}

private fun matchesMinMistakeSeverity(
    profile: CommunityWeaknessProfile,
    minSeverity: EvaluationLossSeverity,
): Boolean {
    if (minSeverity == EvaluationLossSeverity.UNEVALUATED) {
        return (profile.evalLossDistribution[EvaluationLossSeverity.UNEVALUATED] ?: 0) >= 1
    }
    val targetRank = severityRank(minSeverity)
    val qualifyingCount =
        profile.evalLossDistribution.entries
            .filter { (sev, _) -> sev != EvaluationLossSeverity.UNEVALUATED && severityRank(sev) >= targetRank }
            .sumOf { it.value }
    return qualifyingCount >= 1
}

private fun matchesMinEvalLoss(
    evalLossMap: Map<UUID, Double?>,
    minEvalLoss: Double,
): Boolean = evalLossMap.values.any { it != null && it >= minEvalLoss }

private fun severityRank(severity: EvaluationLossSeverity): Int =
    when (severity) {
        EvaluationLossSeverity.NO_CONCERN -> 0
        EvaluationLossSeverity.INACCURACY -> 1
        EvaluationLossSeverity.MISTAKE -> 2
        EvaluationLossSeverity.BLUNDER -> 3
        EvaluationLossSeverity.UNEVALUATED -> -1
    }

private fun toWeaknessResponse(
    profile: CommunityWeaknessProfile,
    repFen: String,
    clusterType: ClusterType = ClusterType.STRUCTURAL,
    recommendationPriority: Double = profile.blunderRate,
): RecurringWeaknessResponse =
    RecurringWeaknessResponse(
        clusterId = profile.clusterId,
        clusterType = clusterType,
        recommendationPriority = recommendationPriority,
        representativeFen = repFen,
        memberPositionCount = profile.memberPositionCount,
        totalOccurrences = profile.totalOccurrences,
        distinctGamesCount = profile.distinctGamesCount,
        mistakeCount = profile.mistakeCount,
        mistakeFrequency = profile.mistakeFrequency,
        blunderRate = profile.blunderRate,
        evaluatedOccurrences = profile.evaluatedOccurrences,
        unevaluatedOccurrences = profile.unevaluatedOccurrences,
        evalLossDistribution = profile.evalLossDistribution.mapKeys { it.key.name },
        evalLossPercentages = profile.evalLossPercentages.mapKeys { it.key.name },
        timingProfile = profile.timingProfile.mapKeys { it.key.name },
        formatBreakdown = profile.formatBreakdown,
    )

private fun matchesTimeControl(
    occ: PositionOccurrence,
    timeControls: List<String>,
): Boolean {
    val tc = occ.game.timeControl?.uppercase() ?: return false
    val canonicalSet = timeControls.map { it.uppercase() }.toSet()
    return tc in canonicalSet || canonicalSet.any { tc.startsWith(it) }
}

private fun matchesDateRange(
    occ: PositionOccurrence,
    fromDate: String?,
    toDate: String?,
): Boolean {
    if (fromDate.isNullOrBlank() && toDate.isNullOrBlank()) return true
    val playedAt = occ.game.playedAt ?: return false
    val from = fromDate?.let { RecurringDiscoveryRequest.parseDateBoundary(it, false) }
    val to = toDate?.let { RecurringDiscoveryRequest.parseDateBoundary(it, true) }
    if (from != null && playedAt.isBefore(from)) return false
    if (to != null && playedAt.isAfter(to)) return false
    return true
}

private fun buildPartialWarning(resolved: ResolvedSnapshotsResult): String? =
    if (resolved.failedTypes.isNotEmpty()) {
        "Partial discovery: ${resolved.failedTypes.joinToString {
            it.first.name.lowercase()
        }} clustering failed; ${resolved.snapshots.map {
            it.clusterType.name.lowercase()
        }.joinToString()} clusters refreshed."
    } else {
        null
    }

private val guestTokenRandom = SecureRandom()

private const val GUEST_TOKEN_BYTES = 32

private fun newGuestAccessToken(): String {
    val bytes = ByteArray(GUEST_TOKEN_BYTES)
    guestTokenRandom.nextBytes(bytes)
    return Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)
}

private const val JOB_ACCESS_DENIED = "Authentication or a valid discovery job token is required"

private fun authorizeJobAccess(
    state: DiscoveryJobState,
    principalUserId: UUID?,
    guestAccessToken: String?,
    ownsAccount: (UUID) -> Boolean,
) {
    val expected = state.guestAccessToken
    val guestTokenMatches =
        expected != null &&
            guestAccessToken != null &&
            MessageDigest.isEqual(expected.toByteArray(), guestAccessToken.toByteArray())
    when {
        guestTokenMatches -> return
        principalUserId == null -> throw UnauthenticatedException(JOB_ACCESS_DENIED)
        state.initiatorUserId == principalUserId -> return
        state.initiatorUserId == null && ownsAccount(state.accountId) -> return
        else -> throw ForbiddenAccountException("Discovery job belongs to another user")
    }
}

private fun toResponse(
    state: DiscoveryJobState,
    includeGuestAccessToken: Boolean = false,
): RecurringDiscoveryJobResponse =
    synchronized(state) {
        RecurringDiscoveryJobResponse(
            jobId = state.jobId,
            accountId = state.accountId,
            status = state.status.name,
            progressPercent = state.progressPercent,
            stage = state.stage.name,
            errorMessage = state.errorMessage,
            warningMessage = state.warningMessage,
            createdAt = state.createdAt,
            updatedAt = state.updatedAt,
            guestAccessToken = if (includeGuestAccessToken) state.guestAccessToken else null,
        )
    }

/**
 * A discovery trigger found another non-terminal job for the account that could not be pre-empted.
 * Cancelling a finished job is not a conflict: it is a no-op that reports the terminal state.
 */
class DiscoveryJobConflictException(
    message: String,
) : IllegalStateException(message)
