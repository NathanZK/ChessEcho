package com.chessprobe.service

import com.chessprobe.domain.AsyncJob
import com.chessprobe.domain.ChessAccount
import com.chessprobe.domain.Position
import com.chessprobe.repository.AsyncJobRepository
import com.chessprobe.repository.PositionOccurrenceRepository
import com.chessprobe.service.auth.AuthenticatedPrincipal
import com.chessprobe.service.clustering.DynamicContinuationCoordinator
import com.chessprobe.test.arg
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.assertThrows
import org.mockito.kotlin.any
import org.mockito.kotlin.doThrow
import org.mockito.kotlin.eq
import org.mockito.kotlin.mock
import org.mockito.kotlin.never
import org.mockito.kotlin.verify
import org.mockito.kotlin.whenever
import org.springframework.dao.TransientDataAccessResourceException
import org.springframework.orm.jpa.JpaSystemException
import org.springframework.transaction.PlatformTransactionManager
import org.springframework.transaction.support.SimpleTransactionStatus
import org.springframework.transaction.support.TransactionTemplate
import java.time.Duration
import java.time.Instant
import java.util.UUID
import kotlin.test.assertEquals

class AnalysisTriggerServiceTest {
    private val asyncJobRepository: AsyncJobRepository = mock()
    private val positionOccurrenceRepository: PositionOccurrenceRepository = mock()
    private val orchestrator: EngineAnalysisOrchestrator = mock()
    private val continuationCoordinator: DynamicContinuationCoordinator = mock()
    private val accountOwnershipService: AccountOwnershipService = mock()
    private lateinit var service: AnalysisTriggerService

    private val account = ChessAccount(platform = "CHESS_COM", username = "tester")
    private val position = Position(hash = "h", fen = "f")
    private val claimToken = UUID.randomUUID()

    @BeforeEach
    fun setup() {
        val transactionManager = mock<PlatformTransactionManager>()
        whenever(transactionManager.getTransaction(any())).thenReturn(SimpleTransactionStatus())
        service =
            AnalysisTriggerService(
                asyncJobRepository = asyncJobRepository,
                positionOccurrenceRepository = positionOccurrenceRepository,
                engineAnalysisOrchestrator = orchestrator,
                accountOwnershipService = accountOwnershipService,
                transactionTemplate = TransactionTemplate(transactionManager),
                dynamicContinuationCoordinator = continuationCoordinator,
            )
        whenever(asyncJobRepository.save(any<AsyncJob>())).thenAnswer { it.arg<AsyncJob>(0) }
    }

    private fun job(
        status: String = "COMPLETED",
        analysisStatus: String = "NOT_STARTED",
        updatedAt: Instant = Instant.now(),
        workerToken: UUID? = claimToken,
    ): AsyncJob =
        AsyncJob(
            chessAccount = account,
            username = "tester",
            platform = "CHESS_COM",
            status = status,
            analysisStatus = analysisStatus,
            analysisMultiPv = 3,
            updatedAt = updatedAt,
            workerToken = workerToken,
        ).also { whenever(asyncJobRepository.findByIdForUpdate(it.id)).thenReturn(it) }

    @Test
    fun `claim marks a completed import as ANALYZING`() {
        val job = job()

        val claimed = service.claim(job.id, null)

        assertEquals("ANALYZING", claimed.analysisStatus)
        verify(accountOwnershipService).authorizeJob(job, null)
    }

    @Test
    fun `claim of an unknown job is not found`() {
        assertThrows<NoSuchElementException> { service.claim(UUID.randomUUID(), null) }
    }

    @Test
    fun `claim rejects an import that has not completed`() {
        val job = job(status = "PROCESSING")

        assertThrows<AnalysisNotTriggerableException> { service.claim(job.id, null) }
        assertEquals("NOT_STARTED", job.analysisStatus)
    }

    @Test
    fun `claim rejects a job whose analysis is already running`() {
        val job = job(analysisStatus = "ANALYZING")

        assertThrows<AnalysisNotTriggerableException> { service.claim(job.id, null) }
    }

    @Test
    fun `claim reclaims an analysis whose claim is stale`() {
        val job = job(analysisStatus = "ANALYZING", updatedAt = Instant.now().minus(Duration.ofHours(1)))

        assertEquals("ANALYZING", service.claim(job.id, null).analysisStatus)
    }

    @Test
    fun `claim allows retrying a failed analysis`() {
        val job = job(analysisStatus = "FAILED")

        assertEquals("ANALYZING", service.claim(job.id, null).analysisStatus)
    }

    @Test
    fun `claim propagates ownership failures without changing state`() {
        val job = job()
        val principal = AuthenticatedPrincipal(UUID.randomUUID(), devPrincipal = false)
        doThrow(ForbiddenAccountException()).whenever(accountOwnershipService).authorizeJob(job, principal)

        assertThrows<ForbiddenAccountException> { service.claim(job.id, principal) }
        assertEquals("NOT_STARTED", job.analysisStatus)
    }

    @Test
    fun `runAnalysis analyzes the account positions with the job MultiPV and completes`() {
        val job = job(analysisStatus = "ANALYZING")
        whenever(positionOccurrenceRepository.findDistinctPositionsByChessAccountId(account.id)).thenReturn(listOf(position))
        whenever(orchestrator.analyzeAffectedPositions(eq(setOf(position.id)), eq(3), any())).thenReturn(AnalysisOutcome())

        service.runAnalysis(job.id, claimToken)

        verify(continuationCoordinator).enqueuePositions(setOf(position.id))
        assertEquals("COMPLETED", job.analysisStatus)
    }

    @Test
    fun `a transient failure renewing the claim is logged and the run continues`() {
        val job = job(analysisStatus = "ANALYZING")
        whenever(positionOccurrenceRepository.findDistinctPositionsByChessAccountId(account.id)).thenReturn(listOf(position))
        whenever(asyncJobRepository.renewAnalysisClaim(any(), any(), any()))
            .thenThrow(TransientDataAccessResourceException("connection blip"))
        whenever(orchestrator.analyzeAffectedPositions(eq(setOf(position.id)), eq(3), any())).thenAnswer {
            it.getArgument<() -> Unit>(2).invoke()
            AnalysisOutcome()
        }

        service.runAnalysis(job.id, claimToken)

        assertEquals("COMPLETED", job.analysisStatus)
    }

    @Test
    fun `runAnalysis records failed positions as FAILED`() {
        val job = job(analysisStatus = "ANALYZING")
        whenever(positionOccurrenceRepository.findDistinctPositionsByChessAccountId(account.id)).thenReturn(listOf(position))
        whenever(orchestrator.analyzeAffectedPositions(eq(setOf(position.id)), eq(3), any()))
            .thenReturn(AnalysisOutcome(setOf(position.id)))

        service.runAnalysis(job.id, claimToken)

        assertEquals("FAILED", job.analysisStatus)
        assertEquals(setOf(position.id), job.failedPositionIds)
    }

    @Test
    fun `runAnalysis marks FAILED when the orchestrator throws`() {
        val job = job(analysisStatus = "ANALYZING")
        whenever(positionOccurrenceRepository.findDistinctPositionsByChessAccountId(account.id)).thenReturn(listOf(position))
        whenever(orchestrator.analyzeAffectedPositions(any(), any(), any())).thenThrow(JpaSystemException(RuntimeException("db")))

        service.runAnalysis(job.id, claimToken)

        assertEquals("FAILED", job.analysisStatus)
    }

    @Test
    fun `runAnalysis does nothing for a job that is no longer ANALYZING`() {
        val job = job(analysisStatus = "COMPLETED")

        service.runAnalysis(job.id, claimToken)

        verify(orchestrator, never()).analyzeAffectedPositions(any(), any(), any())
        assertEquals("COMPLETED", job.analysisStatus)
    }
}
