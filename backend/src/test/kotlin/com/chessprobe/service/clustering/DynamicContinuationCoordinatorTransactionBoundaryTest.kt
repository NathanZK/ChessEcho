package com.chessprobe.service.clustering

import com.chessprobe.config.PositionClusteringProperties
import com.chessprobe.domain.Position
import com.chessprobe.domain.clustering.PositionContinuationArtifact
import com.chessprobe.domain.clustering.PositionContinuationStatus
import com.chessprobe.domain.continuation.TerminationReason
import com.chessprobe.repository.PositionRepository
import com.chessprobe.repository.clustering.PositionContinuationArtifactRepository
import com.chessprobe.service.FullPvAnalysisResult
import com.chessprobe.service.PvContinuationResult
import com.chessprobe.service.QuiescenceOptions
import com.chessprobe.service.StockfishService
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.mockito.kotlin.any
import org.mockito.kotlin.anyOrNull
import org.mockito.kotlin.doAnswer
import org.mockito.kotlin.doReturn
import org.mockito.kotlin.eq
import org.mockito.kotlin.mock
import org.mockito.kotlin.whenever
import org.springframework.transaction.support.TransactionTemplate
import java.util.Optional
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * Issue #827: repository writes run in short programmatic transactions (including from the
 * background precompute worker, which self-invokes and so bypasses `@Transactional` proxies),
 * while Stockfish searches run outside any transaction.
 */
class DynamicContinuationCoordinatorTransactionBoundaryTest {
    private val artifactRepository: PositionContinuationArtifactRepository = mock()

    // The coordinator's worker thread starts in its constructor and immediately calls this mock.
    // Stubbing a mock while another thread invokes it is unsafe in Mockito (the stub can attach to
    // the worker's call), so every answer is installed at creation and tests only fill this map.
    private val knownPositions = ConcurrentHashMap<UUID, Position>()
    private val positionRepository: PositionRepository =
        mock {
            on { findEligiblePositionsForContinuation(any(), any(), any(), any()) } doReturn emptyList()
            on { findById(any()) } doAnswer { Optional.ofNullable(knownPositions[it.getArgument<UUID>(0)]) }
        }
    private val stockfishService: StockfishService = mock()
    private val transactionManager = RecordingTransactionManager()

    private val coordinator =
        DynamicContinuationCoordinator(
            artifactRepository = artifactRepository,
            positionRepository = positionRepository,
            stockfishService = stockfishService,
            properties = PositionClusteringProperties(),
            transactionTemplate = TransactionTemplate(transactionManager),
            engineDigestProvider = { "test-engine-digest" },
        )

    @AfterEach
    fun tearDown() {
        coordinator.destroy()
    }

    @Test
    fun `claims and completes inside short transactions while engine searches run outside any transaction`() {
        val positionId = UUID.randomUUID()
        val fen = "r1bqkbnr/1ppp1ppp/p1B5/4p3/4P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 0 4"
        val position = Position(id = positionId, fen = fen, hash = "hash-tx")
        val observed = mutableMapOf<String, Boolean>()

        whenever(artifactRepository.findByPositionIdAndConfigHash(positionId, coordinator.defaultConfigHash))
            .thenReturn(null)
            .thenReturn(
                PositionContinuationArtifact(
                    positionId = positionId,
                    configHash = coordinator.defaultConfigHash,
                    status = PositionContinuationStatus.COMPLETED,
                ),
            )
        whenever(artifactRepository.insertPendingIfAbsent(any(), any(), any(), any(), any(), any())).thenAnswer {
            observed["claim"] = transactionManager.isActive()
            1
        }
        whenever(stockfishService.analyzeFullPv(eq(fen), eq(10), any(), anyOrNull(), any())).thenAnswer {
            observed["nominal"] = transactionManager.isActive()
            FullPvAnalysisResult(achievedDepth = 10, moves = listOf("d7c6"))
        }
        whenever(stockfishService.resolveForcingPvContinuation(any(), any<QuiescenceOptions>())).thenAnswer {
            observed["quiescence"] = transactionManager.isActive()
            quietQuiescenceResult(listOf("d2d4"))
        }
        whenever(
            artifactRepository.completeLeasedArtifact(
                any(),
                any(),
                any(),
                anyOrNull(),
                anyOrNull(),
                anyOrNull(),
                anyOrNull(),
                anyOrNull(),
                anyOrNull(),
                anyOrNull(),
                any(),
            ),
        ).thenAnswer {
            observed["complete"] = transactionManager.isActive()
            1
        }

        coordinator.getOrComputeContinuation(position)

        assertEquals(mapOf("claim" to true, "nominal" to false, "quiescence" to false, "complete" to true), observed)
        assertEquals(2, transactionManager.commitCount)
    }

    @Test
    fun `repository writes commit in their own transaction even when the caller already holds one`() {
        val positionId = UUID.randomUUID()
        val fen = "r1bqkbnr/1ppp1ppp/p1B5/4p3/4P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 0 4"
        val position = Position(id = positionId, fen = fen, hash = "hash-nested")
        val observedDepth = mutableMapOf<String, Int>()

        whenever(artifactRepository.findByPositionIdAndConfigHash(positionId, coordinator.defaultConfigHash))
            .thenReturn(null)
            .thenReturn(
                PositionContinuationArtifact(
                    positionId = positionId,
                    configHash = coordinator.defaultConfigHash,
                    status = PositionContinuationStatus.COMPLETED,
                ),
            )
        whenever(artifactRepository.insertPendingIfAbsent(any(), any(), any(), any(), any(), any())).thenAnswer {
            observedDepth["claim"] = transactionManager.depth()
            1
        }
        whenever(stockfishService.analyzeFullPv(eq(fen), eq(10), any(), anyOrNull(), any()))
            .thenReturn(FullPvAnalysisResult(achievedDepth = 10, moves = listOf("d7c6")))
        whenever(stockfishService.resolveForcingPvContinuation(any(), any<QuiescenceOptions>()))
            .thenReturn(quietQuiescenceResult(listOf("d2d4")))
        whenever(
            artifactRepository.completeLeasedArtifact(
                any(),
                any(),
                any(),
                anyOrNull(),
                anyOrNull(),
                anyOrNull(),
                anyOrNull(),
                anyOrNull(),
                anyOrNull(),
                anyOrNull(),
                any(),
            ),
        ).thenAnswer {
            observedDepth["complete"] = transactionManager.depth()
            1
        }

        TransactionTemplate(transactionManager).execute { coordinator.getOrComputeContinuation(position) }

        // Depth 2 = a new physical transaction nested under the caller's, so the lease is
        // committed (and visible to other workers) independently of the caller's transaction.
        assertEquals(mapOf("claim" to 2, "complete" to 2), observedDepth)
    }

    @Test
    fun `failed engine search records failure inside its own transaction`() {
        val positionId = UUID.randomUUID()
        val fen = "r1bqkbnr/1ppp1ppp/p1B5/4p3/4P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 0 4"
        val position = Position(id = positionId, fen = fen, hash = "hash-tx-fail")
        var failInTx: Boolean? = null
        var engineInTx: Boolean? = null

        whenever(artifactRepository.findByPositionIdAndConfigHash(positionId, coordinator.defaultConfigHash))
            .thenReturn(null)
            .thenReturn(
                PositionContinuationArtifact(
                    positionId = positionId,
                    configHash = coordinator.defaultConfigHash,
                    status = PositionContinuationStatus.FAILED,
                ),
            )
        whenever(artifactRepository.insertPendingIfAbsent(any(), any(), any(), any(), any(), any())).thenReturn(1)
        whenever(stockfishService.analyzeFullPv(eq(fen), eq(10), any(), anyOrNull(), any())).thenAnswer {
            engineInTx = transactionManager.isActive()
            throw IllegalStateException("engine crashed")
        }
        whenever(artifactRepository.failLeasedArtifact(any(), any(), any(), any(), anyOrNull(), anyOrNull(), any())).thenAnswer {
            failInTx = transactionManager.isActive()
            1
        }

        val result = coordinator.getOrComputeContinuation(position)

        assertEquals(PositionContinuationStatus.FAILED, result.status)
        assertEquals(false, engineInTx)
        assertEquals(true, failInTx)
    }

    @Test
    fun `background precompute worker claims artifacts inside a transaction`() {
        val positionId = UUID.randomUUID()
        val fen = "r1bqkbnr/1ppp1ppp/p1B5/4p3/4P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 0 4"
        val position = Position(id = positionId, fen = fen, hash = "hash-bg")
        val claimed = CountDownLatch(1)
        var claimInTx: Boolean? = null

        knownPositions[positionId] = position
        whenever(artifactRepository.findByPositionIdAndConfigHash(positionId, coordinator.defaultConfigHash)).thenReturn(null)
        whenever(artifactRepository.insertPendingIfAbsent(any(), eq(positionId), any(), any(), any(), any())).thenAnswer {
            claimInTx = transactionManager.isActive()
            claimed.countDown()
            0
        }

        coordinator.enqueuePositions(listOf(positionId))

        assertTrue(claimed.await(30, TimeUnit.SECONDS), "background worker never attempted the claim")
        assertEquals(true, claimInTx)
    }

    private fun quietQuiescenceResult(moves: List<String>) =
        PvContinuationResult(
            originalFen = "fen1",
            terminalFen = "fen2",
            moves = moves,
            sanMoves = moves,
            score = null,
            pliesResolved = moves.size,
            isTerminal = false,
            terminationReason = TerminationReason.QUIET_STOP,
        )
}
