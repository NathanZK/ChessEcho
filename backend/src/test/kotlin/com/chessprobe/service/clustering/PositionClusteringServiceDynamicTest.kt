package com.chessprobe.service.clustering

import com.chessprobe.AbstractIntegrationTest
import com.chessprobe.domain.ChessAccount
import com.chessprobe.domain.Position
import com.chessprobe.domain.clustering.ClusterType
import com.chessprobe.domain.clustering.PositionClusterAssignmentStatus
import com.chessprobe.domain.clustering.PositionClusterSnapshotStatus
import com.chessprobe.domain.clustering.PositionContinuationArtifact
import com.chessprobe.domain.clustering.PositionContinuationStatus
import com.chessprobe.domain.clustering.TacticalResolutionStatus
import com.chessprobe.repository.GameRepository
import com.chessprobe.repository.PositionOccurrenceRepository
import com.chessprobe.repository.PositionRepository
import com.chessprobe.repository.clustering.PositionClusterAssignmentRepository
import com.chessprobe.repository.clustering.PositionClusterRepository
import com.chessprobe.repository.clustering.PositionContinuationArtifactRepository
import com.chessprobe.service.FullPvAnalysisResult
import com.chessprobe.service.PvContinuationResult
import com.chessprobe.service.QuiescenceOptions
import com.chessprobe.service.StockfishService
import com.chessprobe.service.continuation.TerminationReason
import com.chessprobe.testsupport.WeaknessTestFixtures
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.mockito.kotlin.any
import org.mockito.kotlin.anyOrNull
import org.mockito.kotlin.doAnswer
import org.mockito.kotlin.mock
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.test.context.TestConfiguration
import org.springframework.context.annotation.Bean
import org.springframework.context.annotation.Primary
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit

/**
 * Issue #827 end-to-end: queued positions flow through the real [DynamicContinuationCoordinator]
 * background worker into Postgres continuation artifacts, are scored by the real
 * `JpaPersonalDynamicCorpusProvider`, and produce an ACTIVE dynamic cluster snapshot.
 *
 * Only Stockfish is substituted (no engine binary in the test environment); every database write
 * runs against Postgres, which is where the original `TransactionRequiredException` surfaced.
 */
class PositionClusteringServiceDynamicTest : AbstractIntegrationTest() {
    /**
     * Replaces Stockfish with a mock whose answers are installed at creation. The coordinator's
     * worker thread may call the engine at any time (for example, recovering positions left by other
     * tests), and stubbing a mock while another thread invokes it is unsafe in Mockito, so tests
     * only register expected lines in [nominalByFen] instead of re-stubbing.
     */
    @TestConfiguration
    class FakeEngineConfig {
        @Bean
        @Primary
        fun fakeStockfishService(): StockfishService =
            mock {
                on { analyzeFullPv(any(), any(), any(), anyOrNull(), any()) } doAnswer { invocation ->
                    val fen = invocation.getArgument<String>(0)
                    val moves = nominalByFen[fen] ?: error("No engine line registered for $fen")
                    FullPvAnalysisResult(achievedDepth = invocation.getArgument(1), moves = moves)
                }
                on { resolveForcingPvContinuation(any(), any<QuiescenceOptions>()) } doAnswer { invocation ->
                    val fen = invocation.getArgument<String>(0)
                    PvContinuationResult(
                        originalFen = fen,
                        terminalFen = fen,
                        moves = emptyList(),
                        sanMoves = emptyList(),
                        score = null,
                        pliesResolved = 0,
                        isTerminal = false,
                        terminationReason = TerminationReason.QUIET_STOP,
                    )
                }
            }
    }

    @Autowired
    private lateinit var coordinator: DynamicContinuationCoordinator

    @Autowired
    private lateinit var clusteringService: PositionClusteringService

    @Autowired
    private lateinit var positionRepository: PositionRepository

    @Autowired
    private lateinit var gameRepository: GameRepository

    @Autowired
    private lateinit var occurrenceRepository: PositionOccurrenceRepository

    @Autowired
    private lateinit var artifactRepository: PositionContinuationArtifactRepository

    @Autowired
    private lateinit var clusterRepository: PositionClusterRepository

    @Autowired
    private lateinit var assignmentRepository: PositionClusterAssignmentRepository

    private var account: ChessAccount? = null

    @AfterEach
    fun cleanUp() {
        account?.let { cleanTenantData(accountId = it.id) }
        nominalByFen.clear()
    }

    @Test
    fun `queued positions are precomputed by the background worker and cluster into an active dynamic snapshot`() {
        val testAccount = createTestAccount().also { account = it }
        // The same rook-check tactic with an irrelevant pawn moved, so the dynamic tokens match.
        val fens =
            listOf(
                "4k3/8/8/8/8/8/6P1/R3K3 w - - 0 1",
                "4k3/8/8/8/8/7P/8/R3K3 w - - 0 1",
                "4k3/8/8/8/8/8/7P/R3K3 w - - 0 1",
                "4k3/8/8/8/8/6P1/8/R3K3 w - - 0 1",
            )
        val positions = fens.map { seedPositionPlayedBy(testAccount, it) }
        val positionIds = positions.map { it.id }.toSet()
        // Real Stockfish emits UCI; one SAN line also proves the notation fallback end to end.
        val lines = fens.associateWith { listOf("a1a8", "e8e7") } + (fens.last() to listOf("Ra8+", "Ke7"))
        nominalByFen.putAll(lines)

        coordinator.enqueuePositions(positionIds)
        val artifacts = awaitTerminalArtifacts(positionIds)

        artifacts.forEach { artifact ->
            assertEquals(PositionContinuationStatus.COMPLETED, artifact.status, "artifact error: ${artifact.errorMessage}")
            assertEquals(TacticalResolutionStatus.RESOLVED_QUIET, artifact.resolutionStatus)
            assertEquals("a1a8 e8e7", artifact.nominalMoves)
            assertNull(artifact.leaseToken, "lease must be released once completion commits")
        }

        val snapshot =
            clusteringService
                .generateClusterSnapshot(testAccount.id, clusterType = ClusterType.DYNAMIC, promoteToActive = true)
                .get(30, TimeUnit.SECONDS)

        assertEquals(PositionClusterSnapshotStatus.ACTIVE, snapshot.status)
        assertEquals(ClusterType.DYNAMIC, snapshot.clusterType)
        assertEquals(positions.size, snapshot.totalPositions)
        assertEquals(positions.size, snapshot.analyzedPositionCount)
        assertTrue(snapshot.clusterCount >= 1, "expected at least one dynamic cluster, got ${snapshot.clusterCount}")

        val clusters = clusterRepository.findBySnapshotIdOrderByClusterIndexAsc(snapshot.id)
        assertEquals(snapshot.clusterCount, clusters.size)
        assertTrue(clusters.all { it.size > 0 }, "every cluster must have occurrences")

        val assignments = assignmentRepository.findByIdSnapshotId(snapshot.id)
        assertEquals(positionIds, assignments.map { it.id.positionId }.toSet())
        assertTrue(
            assignments.any { it.assignmentStatus != PositionClusterAssignmentStatus.ISOLATE && it.clusterId != null },
            "expected evaluated positions to be assigned to a cluster",
        )
    }

    private fun seedPositionPlayedBy(
        account: ChessAccount,
        fen: String,
    ): Position {
        val position = positionRepository.save(WeaknessTestFixtures.createPosition(fen = fen))
        val game = gameRepository.save(WeaknessTestFixtures.createGame(account = account))
        occurrenceRepository.save(WeaknessTestFixtures.createOccurrence(game = game, position = position, account = account))
        return position
    }

    private fun awaitTerminalArtifacts(positionIds: Set<UUID>): List<PositionContinuationArtifact> {
        val deadline = System.currentTimeMillis() + TimeUnit.SECONDS.toMillis(AWAIT_SECONDS)
        while (System.currentTimeMillis() < deadline) {
            val artifacts = artifactRepository.findByPositionIdInAndConfigHash(positionIds, coordinator.defaultConfigHash)
            val terminal = artifacts.filter { it.status != PositionContinuationStatus.PENDING }
            if (terminal.size == positionIds.size) return terminal
            TimeUnit.MILLISECONDS.sleep(POLL_MILLIS)
        }
        val seen = artifactRepository.findByPositionIdInAndConfigHash(positionIds, coordinator.defaultConfigHash)
        error("Timed out waiting for continuation artifacts; saw ${seen.map { it.positionId to it.status }}")
    }

    private companion object {
        const val AWAIT_SECONDS = 30L
        const val POLL_MILLIS = 100L

        /** Engine lines the fake Stockfish returns, keyed by FEN. */
        val nominalByFen = ConcurrentHashMap<String, List<String>>()
    }
}
