package com.chessprobe.service.weakness

import com.chessprobe.domain.ChessAccount
import com.chessprobe.domain.DiscoveryJobStatus
import com.chessprobe.domain.DiscoveryStage
import com.chessprobe.domain.clustering.ClusterType
import com.chessprobe.domain.clustering.PositionClusterSnapshot
import com.chessprobe.domain.clustering.PositionClusterSnapshotStatus
import com.chessprobe.dto.RecurringDiscoveryJobResponse
import com.chessprobe.dto.RecurringDiscoveryRequest
import com.chessprobe.repository.PositionOccurrenceRepository
import com.chessprobe.repository.clustering.PositionClusterSnapshotRepository
import com.chessprobe.service.ForbiddenAccountException
import com.chessprobe.service.auth.UnauthenticatedException
import com.chessprobe.service.clustering.ClusteringInProgressException
import com.chessprobe.service.clustering.PositionClusteringService
import org.slf4j.LoggerFactory
import org.springframework.stereotype.Service
import java.security.MessageDigest
import java.security.SecureRandom
import java.time.Instant
import java.util.Base64
import java.util.UUID
import java.util.concurrent.CompletionException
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
    /** Set on a COMPLETED job where some cluster types failed. */
    @Volatile var warningMessage: String? = null,
    /** Types whose clusters this job could not replace; set when the job finishes. */
    @Volatile var failedClusterTypes: List<ClusterType> = emptyList(),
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

/** What a job's generation step produced, per cluster type. */
private class BuildOutcome {
    val generated = mutableListOf<PositionClusterSnapshot>()
    val reused = mutableListOf<ClusterType>()
    val failed = mutableListOf<Pair<ClusterType, Exception>>()
}

/**
 * Runs asynchronous recurring-weakness discovery jobs: generates the account's missing (or, on request, all) cluster
 * snapshots and promotes them together when the job completes, so the previous clusters stay served until then.
 * Statistics are not computed here; see [RecurringWeaknessQueryService].
 *
 * Jobs and the per-account active-job lock are held in memory only and are lost on restart. Pipelines run on
 * [executor].
 */
@Service
class RecurringWeaknessDiscoveryService(
    private val occurrenceRepository: PositionOccurrenceRepository,
    private val snapshotRepository: PositionClusterSnapshotRepository,
    private val clusteringService: PositionClusteringService,
    private val executor: ExecutorService = Executors.newCachedThreadPool(),
) {
    private val jobs = ConcurrentHashMap<UUID, DiscoveryJobState>()
    private val activeAccountJobs = ConcurrentHashMap<UUID, UUID>()

    /**
     * Registers a QUEUED job and starts its pipeline asynchronously; returns immediately.
     *
     * Jobs without [initiatorUserId] (guests) get a fresh access token, returned only in this response. A
     * signed-in caller pre-empts (cancels) an active guest-started job for the same account.
     *
     * @throws DiscoveryJobConflictException if another non-terminal job for the account cannot be pre-empted.
     */
    fun triggerDiscovery(
        account: ChessAccount,
        request: RecurringDiscoveryRequest,
        initiatorUserId: UUID? = null,
    ): RecurringDiscoveryJobResponse {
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

    /**
     * The account's running job, or null when none is running or the caller may not see it (same rule as
     * [getAuthorizedJob]). Callers must already have authorized access to the account itself.
     */
    fun findActiveJob(
        accountId: UUID,
        principalUserId: UUID?,
        guestAccessToken: String?,
        ownsAccount: (UUID) -> Boolean = { false },
    ): RecurringDiscoveryJobResponse? =
        activeAccountJobs[accountId]
            ?.let { jobs[it] }
            ?.takeIf { !it.status.isTerminal() && canAccessJob(it, principalUserId, guestAccessToken, ownsAccount) }
            ?.let { toResponse(it) }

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

    private fun runPipeline(
        jobState: DiscoveryJobState,
        account: ChessAccount,
        request: RecurringDiscoveryRequest,
    ) {
        try {
            if (!transition(jobState, DiscoveryJobStatus.PROCESSING, DiscoveryStage.INITIALIZING, 10)) return
            val targetTypes = request.clusterType?.let { listOf(it) } ?: ClusterType.entries
            val outcome = BuildOutcome()
            for ((index, type) in targetTypes.withIndex()) {
                if (isCancelled(jobState)) return
                if (!request.rebuild && hasReusableSnapshot(account.id, type)) {
                    outcome.reused.add(type)
                    continue
                }
                val progress = if (index == 0) FIRST_TYPE_PROGRESS else SECOND_TYPE_PROGRESS
                if (!transition(jobState, DiscoveryJobStatus.PROCESSING, DiscoveryStage.CLUSTERING, progress)) return
                generate(jobState, type, outcome)
            }
            completeJob(jobState, outcome)
        } catch (e: Exception) {
            logger.warn("Discovery job {} failed", jobState.jobId, e)
            failJob(jobState, e.message ?: "Unknown error")
        }
    }

    private fun hasReusableSnapshot(
        accountId: UUID,
        type: ClusterType,
    ): Boolean {
        val existing =
            snapshotRepository.findByAccountIdAndClusterTypeAndStatus(accountId, type, PositionClusterSnapshotStatus.ACTIVE)
                ?: return false
        // An empty snapshot built before any games were imported must not hide later data (#828).
        return existing.totalPositions > 0 || occurrenceRepository.countByChessAccountId(accountId) == 0L
    }

    private fun generate(
        jobState: DiscoveryJobState,
        type: ClusterType,
        outcome: BuildOutcome,
    ) {
        try {
            outcome.generated.add(generateWhenFree(jobState, type))
        } catch (e: Exception) {
            logger.warn("Snapshot generation failed for account {} and type {}", jobState.accountId, type, e)
            outcome.failed.add(type to e)
        }
    }

    /**
     * Generates without promoting, so the served clusters change only in [completeJob]. A cancelled or pre-empted job
     * keeps the type's lock until its generation ends, so this one waits for it, until cancelled itself.
     */
    private fun generateWhenFree(
        jobState: DiscoveryJobState,
        type: ClusterType,
    ): PositionClusterSnapshot {
        while (true) {
            try {
                return clusteringService.generateClusterSnapshot(jobState.accountId, type, promoteToActive = false).join()
            } catch (e: CompletionException) {
                if (e.cause !is ClusteringInProgressException || isCancelled(jobState)) throw e
                Thread.sleep(LOCK_RETRY_MS)
            }
        }
    }

    /** Holds the job's monitor while promoting, so a cancel either precedes the promotion or does nothing. */
    private fun completeJob(
        jobState: DiscoveryJobState,
        outcome: BuildOutcome,
    ) = synchronized(jobState) {
        if (jobState.status.isTerminal() || isCancelled(jobState)) {
            return@synchronized
        }
        val failedTypes = outcome.failed.map { it.first }
        jobState.failedClusterTypes = failedTypes
        if (outcome.generated.isEmpty() && outcome.reused.isEmpty()) {
            val reasons = outcome.failed.joinToString("; ") { "${it.first}: ${it.second.message ?: "clustering failed"}" }
            failJob(jobState, "Clustering generation failed: $reasons")
            return@synchronized
        }
        try {
            clusteringService.promoteSnapshots(outcome.generated.map { it.id })
        } catch (e: Exception) {
            logger.warn("Promoting snapshots failed for discovery job {}", jobState.jobId, e)
            jobState.failedClusterTypes = failedTypes + outcome.generated.map { it.clusterType }
            failJob(jobState, "Promoting clusters failed: ${e.message ?: "unknown error"}")
            return@synchronized
        }
        jobState.status = DiscoveryJobStatus.COMPLETED
        jobState.stage = DiscoveryStage.COMPLETE
        jobState.progressPercent = 100
        jobState.warningMessage = partialWarning(outcome)
        jobState.updatedAt = Instant.now()
        activeAccountJobs.remove(jobState.accountId, jobState.jobId)
        jobState.completionLatch.countDown()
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

    private fun failJob(
        jobState: DiscoveryJobState,
        error: String,
    ) = synchronized(jobState) {
        if (jobState.status.isTerminal() || isCancelled(jobState)) {
            return@synchronized
        }
        jobState.status = DiscoveryJobStatus.FAILED
        jobState.stage = DiscoveryStage.FAILED
        jobState.errorMessage = error
        jobState.updatedAt = Instant.now()
        activeAccountJobs.remove(jobState.accountId, jobState.jobId)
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

    internal fun completeJobForTesting(jobState: DiscoveryJobState) =
        completeJob(jobState, BuildOutcome().apply { reused.add(ClusterType.STRUCTURAL) })

    internal fun failJobForTesting(
        jobState: DiscoveryJobState,
        error: String,
    ) = failJob(jobState, error)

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
                stage = DiscoveryStage.CLUSTERING,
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

    /** Logger, the progress reported while each cluster type is generated and the lock polling interval. */
    private companion object {
        val logger = LoggerFactory.getLogger(RecurringWeaknessDiscoveryService::class.java)
        const val FIRST_TYPE_PROGRESS = 15
        const val SECOND_TYPE_PROGRESS = 50
        const val LOCK_RETRY_MS = 200L
    }
}

private fun partialWarning(outcome: BuildOutcome): String? =
    if (outcome.failed.isEmpty()) {
        null
    } else {
        val failed = outcome.failed.joinToString { it.first.name.lowercase() }
        val refreshed = outcome.generated.joinToString { it.clusterType.name.lowercase() }
        val kept = if (refreshed.isEmpty()) "." else "; $refreshed clusters refreshed."
        "Partial discovery: $failed clustering failed$kept"
    }

private val guestTokenRandom = SecureRandom()

private const val GUEST_TOKEN_BYTES = 32

private fun newGuestAccessToken(): String {
    val bytes = ByteArray(GUEST_TOKEN_BYTES)
    guestTokenRandom.nextBytes(bytes)
    return Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)
}

private const val JOB_ACCESS_DENIED = "Authentication or a valid discovery job token is required"

private fun canAccessJob(
    state: DiscoveryJobState,
    principalUserId: UUID?,
    guestAccessToken: String?,
    ownsAccount: (UUID) -> Boolean,
): Boolean {
    val expected = state.guestAccessToken
    val guestTokenMatches =
        expected != null &&
            guestAccessToken != null &&
            MessageDigest.isEqual(expected.toByteArray(), guestAccessToken.toByteArray())
    return guestTokenMatches ||
        (principalUserId != null && state.initiatorUserId == principalUserId) ||
        (principalUserId != null && state.initiatorUserId == null && ownsAccount(state.accountId))
}

private fun authorizeJobAccess(
    state: DiscoveryJobState,
    principalUserId: UUID?,
    guestAccessToken: String?,
    ownsAccount: (UUID) -> Boolean,
) {
    if (canAccessJob(state, principalUserId, guestAccessToken, ownsAccount)) return
    if (principalUserId == null) throw UnauthenticatedException(JOB_ACCESS_DENIED)
    throw ForbiddenAccountException("Discovery job belongs to another user")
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
            failedClusterTypes = state.failedClusterTypes,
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
