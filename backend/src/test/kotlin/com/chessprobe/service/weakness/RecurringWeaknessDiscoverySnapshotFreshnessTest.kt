package com.chessprobe.service.weakness

import com.chessprobe.domain.ChessAccount
import com.chessprobe.domain.DiscoveryJobStatus
import com.chessprobe.domain.clustering.ClusterType
import com.chessprobe.domain.clustering.PositionClusterSnapshot
import com.chessprobe.domain.clustering.PositionClusterSnapshotStatus
import com.chessprobe.dto.RecurringDiscoveryRequest
import com.chessprobe.repository.PositionOccurrenceRepository
import com.chessprobe.repository.clustering.PositionClusterSnapshotRepository
import com.chessprobe.service.clustering.PositionClusteringService
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test
import org.mockito.Mockito.mock
import org.mockito.Mockito.never
import org.mockito.Mockito.verify
import org.mockito.Mockito.`when`
import org.mockito.kotlin.any
import java.util.UUID
import java.util.concurrent.CompletableFuture

/** Snapshot reuse for recurring weakness discovery (#828). */
class RecurringWeaknessDiscoverySnapshotFreshnessTest {
    private val occurrenceRepository = mock(PositionOccurrenceRepository::class.java)
    private val snapshotRepository = mock(PositionClusterSnapshotRepository::class.java)
    private val clusteringService = mock(PositionClusteringService::class.java)
    private val account = ChessAccount(id = UUID.randomUUID(), platform = "CHESS_COM", username = "grandmaster")
    private val structuralOnly = RecurringDiscoveryRequest(clusterType = ClusterType.STRUCTURAL)

    private val service =
        RecurringWeaknessDiscoveryService(
            occurrenceRepository = occurrenceRepository,
            snapshotRepository = snapshotRepository,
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
        `when`(clusteringService.generateClusterSnapshot(account.id, ClusterType.STRUCTURAL, false))
            .thenReturn(CompletableFuture.completedFuture(regenerated))

        assertEquals(DiscoveryJobStatus.COMPLETED.name, runDiscovery())

        verify(clusteringService).generateClusterSnapshot(account.id, ClusterType.STRUCTURAL, false)
        verify(clusteringService).promoteSnapshots(listOf(regenerated.id))
    }

    @Test
    fun `empty active snapshot is reused while the account still has no occurrences`() {
        val empty = snapshot(totalPositions = 0)
        givenActiveSnapshot(empty)
        `when`(occurrenceRepository.countByChessAccountId(account.id)).thenReturn(0L)

        assertEquals(DiscoveryJobStatus.COMPLETED.name, runDiscovery())

        verify(clusteringService, never()).generateClusterSnapshot(any(), any(), any())
    }

    @Test
    fun `populated active snapshot is reused without counting occurrences`() {
        val populated = snapshot(totalPositions = 40)
        givenActiveSnapshot(populated)

        assertEquals(DiscoveryJobStatus.COMPLETED.name, runDiscovery())

        verify(occurrenceRepository, never()).countByChessAccountId(any())
        verify(clusteringService, never()).generateClusterSnapshot(any(), any(), any())
    }
}
