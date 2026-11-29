package com.chessprobe.service

import com.chessprobe.domain.AsyncJob
import com.chessprobe.repository.AsyncJobRepository
import com.chessprobe.repository.PositionOccurrenceRepository
import com.chessprobe.service.auth.AuthenticatedPrincipal
import com.chessprobe.service.clustering.DynamicContinuationCoordinator
import org.slf4j.LoggerFactory
import org.springframework.core.NestedRuntimeException
import org.springframework.scheduling.annotation.Async
import org.springframework.stereotype.Service
import org.springframework.transaction.support.TransactionTemplate
import java.time.Duration
import java.time.Instant
import java.util.UUID

/**
 * Explicit, on-demand Stockfish analysis for a completed import job (#803).
 * Import never starts engine work; callers [claim] a job and then run [runAnalysis]
 * through the Spring proxy so it executes asynchronously. Progress is reported through
 * the job's existing `analysisStatus` (`GET /api/jobs/{id}`).
 */
@Service
class AnalysisTriggerService(
    private val asyncJobRepository: AsyncJobRepository,
    private val positionOccurrenceRepository: PositionOccurrenceRepository,
    private val engineAnalysisOrchestrator: EngineAnalysisOrchestrator,
    private val accountOwnershipService: AccountOwnershipService,
    private val transactionTemplate: TransactionTemplate,
    private val dynamicContinuationCoordinator: DynamicContinuationCoordinator,
) {
    private val log = LoggerFactory.getLogger(javaClass)

    /** Marks a completed import job as ANALYZING, or throws if it cannot be analyzed now. */
    fun claim(
        jobId: UUID,
        principal: AuthenticatedPrincipal?,
    ): AsyncJob =
        checkNotNull(
            transactionTemplate.execute {
                val job = asyncJobRepository.findByIdForUpdate(jobId) ?: throw NoSuchElementException("Job not found: $jobId")
                accountOwnershipService.authorizeJob(job, principal)
                if (job.status != "COMPLETED") {
                    throw AnalysisNotTriggerableException("Import job $jobId has not completed (status=${job.status})")
                }
                val now = Instant.now()
                if (job.analysisStatus == ANALYZING && job.updatedAt.plus(STALE_ANALYSIS_CLAIM).isAfter(now)) {
                    throw AnalysisNotTriggerableException("Analysis is already running for import job $jobId")
                }
                job.analysisStatus = ANALYZING
                job.workerToken = UUID.randomUUID()
                job.failedPositionIds = emptySet()
                job.updatedAt = now
                asyncJobRepository.save(job)
            },
        )

    /**
     * Runs engine analysis for every position of the job's account and records the terminal status.
     * Only the worker holding [claimToken] may run: it renews the claim before each position and stops
     * as soon as the claim is lost, so a reclaimed job never runs alongside its original worker.
     */
    @Async
    fun runAnalysis(
        jobId: UUID,
        claimToken: UUID,
    ) {
        val job = transactionTemplate.execute { asyncJobRepository.findByIdForUpdate(jobId) }
        if (job == null || !ownsClaim(job, claimToken)) return
        val outcome =
            try {
                val positionIds =
                    positionOccurrenceRepository
                        .findDistinctPositionsByChessAccountId(requireNotNull(job.chessAccount).id)
                        .map { it.id }
                        .toSet()
                dynamicContinuationCoordinator.enqueuePositions(positionIds)
                engineAnalysisOrchestrator.analyzeAffectedPositions(positionIds, job.analysisMultiPv) {
                    renewClaim(jobId, claimToken)
                }
            } catch (ex: Exception) {
                log.error("Engine analysis failed for job {}", jobId, ex)
                null
            }
        transactionTemplate.executeWithoutResult {
            val current = asyncJobRepository.findByIdForUpdate(jobId) ?: return@executeWithoutResult
            if (!ownsClaim(current, claimToken)) {
                log.warn("Discarding analysis result for job {}: claim was lost", jobId)
                return@executeWithoutResult
            }
            current.failedPositionIds = outcome?.failedPositionIds ?: emptySet()
            current.analysisStatus = if (outcome != null && outcome.failedPositionIds.isEmpty()) "COMPLETED" else "FAILED"
            current.workerToken = null
            current.updatedAt = Instant.now()
            asyncJobRepository.save(current)
        }
    }

    private fun ownsClaim(
        job: AsyncJob,
        claimToken: UUID,
    ): Boolean = job.analysisStatus == ANALYZING && job.workerToken == claimToken

    private fun renewClaim(
        jobId: UUID,
        claimToken: UUID,
    ) {
        val renewed =
            try {
                transactionTemplate.execute { asyncJobRepository.renewAnalysisClaim(jobId, claimToken, Instant.now()) }
            } catch (ex: NestedRuntimeException) {
                // A failed heartbeat (DataAccessException/TransactionException) is not a lost claim; the next position retries.
                log.warn("Could not renew analysis claim for job {}", jobId, ex)
                return
            }
        check(renewed != 0) { "Analysis claim for job $jobId was lost" }
    }

    private companion object {
        const val ANALYZING = "ANALYZING"

        // A worker that died mid-analysis must not block retries forever.
        val STALE_ANALYSIS_CLAIM: Duration = Duration.ofMinutes(30)
    }
}

/**
 * The import job is not completed or its analysis is already running; mapped to HTTP 409
 * `ANALYSIS_NOT_TRIGGERABLE`.
 */
class AnalysisNotTriggerableException(
    message: String,
) : RuntimeException(message)
