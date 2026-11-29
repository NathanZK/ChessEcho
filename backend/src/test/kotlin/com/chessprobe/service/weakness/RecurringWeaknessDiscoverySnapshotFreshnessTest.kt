package com.chessprobe.service.weakness

import com.chessprobe.domain.ChessAccount
import com.chessprobe.domain.CommunityPatternClassification
import com.chessprobe.domain.DiscoveryJobStatus
import com.chessprobe.domain.Game
import com.chessprobe.domain.Position
import com.chessprobe.domain.PositionOccurrence
import com.chessprobe.domain.clustering.ClusterType
import com.chessprobe.domain.clustering.PositionCluster
import com.chessprobe.domain.clustering.PositionClusterAssignment
import com.chessprobe.domain.clustering.PositionClusterAssignmentId
import com.chessprobe.domain.clustering.PositionClusterAssignmentStatus
import com.chessprobe.domain.clustering.PositionClusterSnapshot
import com.chessprobe.domain.clustering.PositionClusterSnapshotStatus
import com.chessprobe.dto.RecurringDiscoveryRequest
import com.chessprobe.repository.EngineAnalysisRepository
import com.chessprobe.repository.PositionOccurrenceRepository
import com.chessprobe.repository.clustering.PositionClusterAssignmentRepository
import com.chessprobe.repository.clustering.PositionClusterRepository
import com.chessprobe.repository.clustering.PositionClusterSnapshotRepository
import com.chessprobe.service.clustering.CommunityWeaknessProfile
import com.chessprobe.service.clustering.CommunityWeaknessService
import com.chessprobe.service.clustering.PositionClusteringService
import com.chessprobe.service.similarity.SimilarityConcurrencyManager
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test
import org.mockito.Mockito.mock
import org.mockito.Mockito.never
import org.mockito.Mockito.verify
import org.mockito.Mockito.`when`
import org.mockito.kotlin.any
import java.util.Optional
import java.util.UUID
import java.util.concurrent.CompletableFuture

/** Snapshot reuse and evidence ordering for recurring weakness discovery (#828). */
class RecurringWeaknessDiscoverySnapshotFreshnessTest {
    private val occurrenceRepository = mock(PositionOccurrenceRepository::class.java)
    private val engineAnalysisRepository = mock(EngineAnalysisRepository::class.java)
    private val snapshotRepository = mock(PositionClusterSnapshotRepository::class.java)
    private val clusterRepository = mock(PositionClusterRepository::class.java)
    private val assignmentRepository = mock(PositionClusterAssignmentRepository::class.java)
    private val communityWeaknessService = mock(CommunityWeaknessService::class.java)
    private val concurrencyManager = mock(SimilarityConcurrencyManager::class.java)
    private val clusteringService = mock(PositionClusteringService::class.java)
    private val account = ChessAccount(id = UUID.randomUUID(), platform = "CHESS_COM", username = "grandmaster")
    private val structuralOnly = RecurringDiscoveryRequest(clusterType = ClusterType.STRUCTURAL)

    private val service =
        RecurringWeaknessDiscoveryService(
            occurrenceRepository = occurrenceRepository,
            engineAnalysisRepository = engineAnalysisRepository,
            snapshotRepository = snapshotRepository,
            clusterRepository = clusterRepository,
            assignmentRepository = assignmentRepository,
            communityWeaknessService = communityWeaknessService,
            concurrencyManager = concurrencyManager,
            clusteringService = clusteringService,
        )

    private fun snapshot(
        totalPositions: Int,
        version: Int = 1,
        id: UUID = UUID.randomUUID(),
    ) = PositionClusterSnapshot(
        id = id,
        accountId = account.id,
        snapshotVersion = version,
        clusterType = ClusterType.STRUCTURAL,
        status = PositionClusterSnapshotStatus.ACTIVE,
        totalPositions = totalPositions,
    )

    private fun givenActiveSnapshot(active: PositionClusterSnapshot) {
        `when`(
            snapshotRepository.findByAccountIdAndClusterTypeAndStatus(
                account.id,
                ClusterType.STRUCTURAL,
                PositionClusterSnapshotStatus.ACTIVE,
            ),
        ).thenReturn(active)
    }

    private fun runDiscovery(request: RecurringDiscoveryRequest = structuralOnly): String {
        val job = service.triggerDiscovery(account, request)
        service.awaitJobCompletion(job.jobId, timeoutMs = 5000)
        return service.getJob(job.jobId)!!.status
    }

    @Test
    fun `empty active snapshot is regenerated once the account has occurrences`() {
        givenActiveSnapshot(snapshot(totalPositions = 0))
        `when`(occurrenceRepository.countByChessAccountId(account.id)).thenReturn(3L)
        val regenerated = snapshot(totalPositions = 3, version = 2)
        `when`(clusteringService.generateClusterSnapshot(account.id, ClusterType.STRUCTURAL, true))
            .thenReturn(CompletableFuture.completedFuture(regenerated))
        `when`(clusterRepository.findBySnapshotIdOrderByClusterIndexAsc(regenerated.id)).thenReturn(emptyList())

        assertEquals(DiscoveryJobStatus.COMPLETED.name, runDiscovery())

        verify(clusteringService).generateClusterSnapshot(account.id, ClusterType.STRUCTURAL, true)
        verify(clusterRepository).findBySnapshotIdOrderByClusterIndexAsc(regenerated.id)
    }

    @Test
    fun `empty active snapshot is reused while the account still has no occurrences`() {
        val empty = snapshot(totalPositions = 0)
        givenActiveSnapshot(empty)
        `when`(occurrenceRepository.countByChessAccountId(account.id)).thenReturn(0L)
        `when`(clusterRepository.findBySnapshotIdOrderByClusterIndexAsc(empty.id)).thenReturn(emptyList())

        assertEquals(DiscoveryJobStatus.COMPLETED.name, runDiscovery())

        verify(clusteringService, never()).generateClusterSnapshot(any(), any(), any())
        verify(clusterRepository).findBySnapshotIdOrderByClusterIndexAsc(empty.id)
    }

    @Test
    fun `populated active snapshot is reused without counting occurrences`() {
        val populated = snapshot(totalPositions = 40)
        givenActiveSnapshot(populated)
        `when`(clusterRepository.findBySnapshotIdOrderByClusterIndexAsc(populated.id)).thenReturn(emptyList())

        assertEquals(DiscoveryJobStatus.COMPLETED.name, runDiscovery())

        verify(occurrenceRepository, never()).countByChessAccountId(any())
        verify(clusteringService, never()).generateClusterSnapshot(any(), any(), any())
    }

    @Test
    fun `first evidence position matches the cluster representative FEN`() {
        val active = snapshot(totalPositions = 2)
        givenActiveSnapshot(active)
        val cluster = PositionCluster(snapshotId = active.id, clusterIndex = 0, size = 12, centroidVector = "{}")
        `when`(clusterRepository.findBySnapshotIdOrderByClusterIndexAsc(active.id)).thenReturn(listOf(cluster))
        `when`(clusterRepository.findById(cluster.id)).thenReturn(Optional.of(cluster))
        `when`(snapshotRepository.findById(active.id)).thenReturn(Optional.of(active))

        val posA = UUID.randomUUID()
        val posB = UUID.randomUUID()
        `when`(assignmentRepository.findByClusterId(cluster.id)).thenReturn(
            listOf(posA, posB).map {
                PositionClusterAssignment(
                    id = PositionClusterAssignmentId(snapshotId = active.id, positionId = it),
                    clusterId = cluster.id,
                    assignmentStatus = PositionClusterAssignmentStatus.ASSIGNED,
                )
            },
        )
        // Repository order (playedAt DESC, ply, id) puts position B first.
        val ordered =
            listOf(
                occurrence("g1", Position(id = posB, hash = "hb", fen = "8/8/8/8/8/8/8/K6k w - - 0 1")),
                occurrence("g2", Position(id = posA, hash = "ha", fen = "8/8/8/8/8/8/8/k6K b - - 0 1")),
            )
        `when`(occurrenceRepository.findAllByChessAccountIdAndPositionIdIn(account.id, listOf(posA, posB))).thenReturn(ordered)
        `when`(engineAnalysisRepository.findByPositionIdInWithMoveEvaluations(setOf(posA, posB))).thenReturn(emptyList())
        givenRecurringProfile(cluster, ordered)

        assertEquals(DiscoveryJobStatus.COMPLETED.name, runDiscovery())
        val weakness = service.getLatestRecurringWeaknesses(account).single()
        val evidence = service.getClusterPositions(cluster.id, account)

        assertEquals(listOf(posB, posA), evidence.positions.map { it.positionId })
        assertEquals(evidence.positions.first().fen, weakness.representativeFen)
    }

    private fun occurrence(
        platformGameId: String,
        position: Position,
        timeControl: String = "RAPID",
    ) = PositionOccurrence(
        game = Game(chessAccount = account, platformGameId = platformGameId, pgn = "1. e4", timeControl = timeControl),
        position = position,
        chessAccount = account,
        plyNumber = 5,
        movePlayed = "Kb2",
        playerColor = "WHITE",
    )

    @Test
    fun `representative FEN matches the first evidence position even when discovery filters drop it`() {
        val active = snapshot(totalPositions = 2)
        givenActiveSnapshot(active)
        val cluster = PositionCluster(snapshotId = active.id, clusterIndex = 0, size = 12, centroidVector = "{}")
        `when`(clusterRepository.findBySnapshotIdOrderByClusterIndexAsc(active.id)).thenReturn(listOf(cluster))
        `when`(clusterRepository.findById(cluster.id)).thenReturn(Optional.of(cluster))
        `when`(snapshotRepository.findById(active.id)).thenReturn(Optional.of(active))
        val posDaily = UUID.randomUUID()
        val posRapid = UUID.randomUUID()
        `when`(assignmentRepository.findByClusterId(cluster.id)).thenReturn(
            listOf(posDaily, posRapid).map {
                PositionClusterAssignment(
                    id = PositionClusterAssignmentId(snapshotId = active.id, positionId = it),
                    clusterId = cluster.id,
                    assignmentStatus = PositionClusterAssignmentStatus.ASSIGNED,
                )
            },
        )
        // Newest occurrence is a daily game, which the default RAPID/BLITZ/BULLET discovery filter excludes.
        val daily = occurrence("g1", Position(id = posDaily, hash = "hd", fen = "8/8/8/8/8/8/8/K6k w - - 0 1"), "DAILY")
        val rapid = occurrence("g2", Position(id = posRapid, hash = "hr", fen = "8/8/8/8/8/8/8/k6K b - - 0 1"))
        `when`(occurrenceRepository.findAllByChessAccountIdAndPositionIdIn(account.id, listOf(posDaily, posRapid)))
            .thenReturn(listOf(daily, rapid))
        `when`(engineAnalysisRepository.findByPositionIdInWithMoveEvaluations(setOf(posDaily, posRapid))).thenReturn(emptyList())
        givenRecurringProfile(cluster, listOf(rapid))

        assertEquals(DiscoveryJobStatus.COMPLETED.name, runDiscovery())
        val weakness = service.getLatestRecurringWeaknesses(account).single()
        val evidence = service.getClusterPositions(cluster.id, account)

        assertEquals(posDaily, evidence.positions.first().positionId)
        assertEquals(evidence.positions.first().fen, weakness.representativeFen)
    }

    private fun givenRecurringProfile(
        cluster: PositionCluster,
        occurrences: List<PositionOccurrence>,
    ) {
        `when`(concurrencyManager.withPermitOrFallback<Boolean>(any(), any())).thenAnswer {
            it.getArgument<() -> Boolean>(0)()
        }
        val profile =
            CommunityWeaknessProfile(
                clusterId = cluster.id,
                memberPositionCount = 2,
                totalOccurrences = 2,
                distinctGamesCount = 2,
                classification = CommunityPatternClassification.RECURRING_WEAKNESS,
                mistakeCount = 2,
                mistakeFrequency = 100.0,
                blunderRate = 50.0,
                evalLossDistribution = emptyMap(),
                evalLossPercentages = emptyMap(),
                timingProfile = emptyMap(),
                formatBreakdown = mapOf("RAPID" to 2),
            )
        `when`(communityWeaknessService.profileCommunity(cluster, occurrences, occurrences.associate { it.id to null }))
            .thenReturn(profile)
    }
}
