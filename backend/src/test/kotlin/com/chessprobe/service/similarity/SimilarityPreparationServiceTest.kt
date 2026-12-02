package com.chessprobe.service.similarity

import com.chessprobe.config.PositionClusteringProperties
import com.chessprobe.domain.clustering.PositionContinuationArtifact
import com.chessprobe.domain.clustering.PositionContinuationStatus
import com.chessprobe.domain.continuation.TerminationReason
import com.chessprobe.service.FullPvAnalysisResult
import com.chessprobe.service.PvContinuationResult
import com.chessprobe.service.QuiescenceOptions
import com.chessprobe.service.StockfishService
import com.chessprobe.service.clustering.DynamicContinuationCoordinator
import com.chessprobe.testsupport.AbstractContinuationPreparationTest
import com.github.bhlangonijr.chesslib.Board
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.mockito.kotlin.any
import org.mockito.kotlin.anyOrNull
import org.mockito.kotlin.argumentCaptor
import org.mockito.kotlin.doAnswer
import org.mockito.kotlin.doReturn
import org.mockito.kotlin.mock
import org.mockito.kotlin.never
import org.mockito.kotlin.verify
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/** #908: preparation progress states, seeding and queueing, and recovery of dropped positions (PostgreSQL). */
class SimilarityPreparationServiceTest : AbstractContinuationPreparationTest() {
    private val owned = mutableListOf<DynamicContinuationCoordinator>()

    private val stubCoordinator: DynamicContinuationCoordinator = mock { on { defaultConfigHash } doReturn configHash }

    private fun service(coordinator: DynamicContinuationCoordinator = stubCoordinator) =
        SimilarityPreparationService(artifactRepository, occurrenceRepository, coordinator, transactionTemplate)

    @AfterEach
    fun destroyOwnedCoordinators() {
        owned.forEach { it.destroy() }
        owned.forEach { jdbcTemplate.update("DELETE FROM position_continuation_artifact WHERE config_hash = ?", it.defaultConfigHash) }
    }

    @Test
    fun `positions prepared under another allowance are not reused and are recomputed under the new hash`() {
        fun coordinatorWith(allowanceMs: Long) =
            DynamicContinuationCoordinator(
                artifactRepository = mock(),
                positionRepository = mock { on { findEligiblePositionsForContinuation(any(), any(), any(), any()) } doReturn emptyList() },
                stockfishService = mock(),
                properties = PositionClusteringProperties(),
                transactionTemplate = transactionTemplate,
                precomputeTimeoutMs = allowanceMs,
                engineDigestProvider = { "digest" },
            )
        val before = coordinatorWith(1000).also { owned += it }
        val after = coordinatorWith(2000).also { owned += it }
        val account = newAccount()
        val position = play(account)
        artifactRepository.save(
            PositionContinuationArtifact(
                positionId = position.id,
                configHash = before.defaultConfigHash,
                status = PositionContinuationStatus.COMPLETED,
            ),
        )
        val underBefore = SimilarityPreparationService(artifactRepository, occurrenceRepository, before, transactionTemplate)
        val underAfter =
            SimilarityPreparationService(
                artifactRepository,
                occurrenceRepository,
                mock {
                    on { defaultConfigHash } doReturn
                        after.defaultConfigHash
                },
                transactionTemplate,
            )

        assertEquals(PreparationState.READY, underBefore.progress(account.id).state)
        assertEquals(PreparationProgress(PreparationState.NOT_STARTED, 0, 1), underAfter.progress(account.id))

        underAfter.prepare(account.id)

        assertEquals(PreparationProgress(PreparationState.RUNNING, 0, 1), underAfter.progress(account.id))
        assertEquals(
            PositionContinuationStatus.COMPLETED,
            artifactRepository.findByPositionIdAndConfigHash(position.id, before.defaultConfigHash)?.status,
        )
    }

    @Test
    fun `an account with no positions is READY at 0 of 0`() {
        assertEquals(PreparationProgress(PreparationState.READY, 0, 0), service().progress(newAccount().id))
    }

    @Test
    fun `positions without any row are NOT_STARTED`() {
        val account = newAccount()
        play(account)
        play(account)

        assertEquals(PreparationProgress(PreparationState.NOT_STARTED, 0, 2), service().progress(account.id))
    }

    @Test
    fun `pending and failed positions are not prepared and keep the account RUNNING`() {
        val account = newAccount()
        artifact(play(account), PositionContinuationStatus.COMPLETED)
        artifact(play(account), PositionContinuationStatus.PENDING)
        artifact(play(account), PositionContinuationStatus.FAILED, retryCount = 1, reason = TerminationReason.TIMEOUT)

        assertEquals(PreparationProgress(PreparationState.RUNNING, 1, 3), service().progress(account.id))
    }

    @Test
    fun `positions that timed out for good make the account PARTLY_FAILED without counting as prepared`() {
        val account = newAccount()
        artifact(play(account), PositionContinuationStatus.COMPLETED)
        artifact(
            play(account),
            PositionContinuationStatus.FAILED,
            retryCount = DynamicContinuationCoordinator.MAX_RETRIES,
            reason = TerminationReason.TIMEOUT,
        )
        artifact(
            play(account),
            PositionContinuationStatus.FAILED,
            retryCount = DynamicContinuationCoordinator.MAX_RETRIES,
            reason = TerminationReason.TIMEOUT,
        )

        assertEquals(PreparationProgress(PreparationState.PARTLY_FAILED, 1, 3), service().progress(account.id))
    }

    @Test
    fun `prepare seeds PENDING rows and queues exactly those positions, and a second prepare after completion queues nothing`() {
        val account = newAccount()
        val ids = setOf(play(account).id, play(account).id)

        service().prepare(account.id)

        val queued = argumentCaptor<Collection<UUID>>()
        verify(stubCoordinator).enqueuePositions(queued.capture())
        assertEquals(ids, queued.firstValue.toSet())
        assertEquals(PreparationState.RUNNING, service().progress(account.id).state)

        jdbcTemplate.update("UPDATE position_continuation_artifact SET status = 'COMPLETED' WHERE config_hash = ?", configHash)
        val untouched: DynamicContinuationCoordinator = mock { on { defaultConfigHash } doReturn configHash }
        service(untouched).prepare(account.id)

        verify(untouched, never()).enqueuePositions(any())
        assertEquals(PreparationState.READY, service().progress(account.id).state)
    }

    @Test
    fun `positions dropped from a full queue are recovered by the sweep until the account is READY`() {
        val account = newAccount()
        val release = CountDownLatch(1)
        val engine: StockfishService =
            mock {
                on { analyzeFullPv(any(), any(), any(), anyOrNull(), any()) } doAnswer { inv ->
                    release.await(30, TimeUnit.SECONDS)
                    val move =
                        Board()
                            .apply { loadFromFen(inv.getArgument<String>(0)) }
                            .legalMoves()
                            .first()
                            .toString()
                    FullPvAnalysisResult(achievedDepth = inv.getArgument(1), moves = listOf(move))
                }
                on { resolveForcingPvContinuation(any(), any<QuiescenceOptions>()) } doAnswer { inv ->
                    val fen = inv.getArgument<String>(0)
                    PvContinuationResult(fen, fen, emptyList(), emptyList(), null, 0, false, TerminationReason.QUIET_STOP)
                }
            }
        val coordinator =
            DynamicContinuationCoordinator(
                artifactRepository = artifactRepository,
                positionRepository = positionRepository,
                stockfishService = engine,
                properties = PositionClusteringProperties(),
                transactionTemplate = transactionTemplate,
                queueCapacity = 1,
                engineDigestProvider = { "digest-" + UUID.randomUUID() },
            ).also { owned += it }
        val fens =
            listOf(
                "4k3/8/8/8/8/8/6P1/R3K3 w - - 0 1",
                "4k3/8/8/8/8/7P/8/R3K3 w - - 0 1",
                "4k3/8/8/8/8/8/7P/R3K3 w - - 0 1",
                "4k3/8/8/8/8/6P1/8/R3K3 w - - 0 1",
                "4k3/8/8/8/8/5P2/8/R3K3 w - - 0 1",
            )
        fens.forEach { play(account, it) }

        val preparation = service(coordinator)
        preparation.prepare(account.id)

        assertTrue(coordinator.getDroppedPositionsCount() >= 3, "capacity 1 and a blocked worker must drop most of 5 ids")
        release.countDown()
        val deadline = System.currentTimeMillis() + 60_000
        while (preparation.progress(account.id).state != PreparationState.READY && System.currentTimeMillis() < deadline) {
            TimeUnit.MILLISECONDS.sleep(200)
        }
        assertEquals(PreparationProgress(PreparationState.READY, 5, 5), preparation.progress(account.id))
    }
}
