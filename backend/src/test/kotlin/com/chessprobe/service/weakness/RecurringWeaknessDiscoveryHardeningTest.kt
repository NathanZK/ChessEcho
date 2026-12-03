package com.chessprobe.service.weakness

import com.chessprobe.domain.ChessAccount
import com.chessprobe.domain.DiscoveryJobStatus
import com.chessprobe.domain.DiscoveryStage
import com.chessprobe.domain.clustering.ClusterType
import com.chessprobe.domain.clustering.PositionClusterSnapshot
import com.chessprobe.dto.RecurringDiscoveryJobResponse
import com.chessprobe.dto.RecurringDiscoveryRequest
import com.chessprobe.repository.PositionOccurrenceRepository
import com.chessprobe.repository.clustering.PositionClusterSnapshotRepository
import com.chessprobe.service.clustering.PositionClusteringService
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Assertions.fail
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test
import org.mockito.Mockito.mock
import org.mockito.Mockito.verify
import org.mockito.Mockito.`when`
import java.util.UUID
import java.util.concurrent.Callable
import java.util.concurrent.CompletableFuture
import java.util.concurrent.CountDownLatch
import java.util.concurrent.CyclicBarrier
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

class RecurringWeaknessDiscoveryHardeningTest {
    private val occurrenceRepository = mock(PositionOccurrenceRepository::class.java)
    private val snapshotRepository = mock(PositionClusterSnapshotRepository::class.java)
    private val clusteringService = mock(PositionClusteringService::class.java)

    private lateinit var service: RecurringWeaknessDiscoveryService
    private val testAccount =
        ChessAccount(
            id = UUID.randomUUID(),
            platform = "CHESS_COM",
            username = "grandmaster",
        )

    @BeforeEach
    fun setup() {
        service =
            RecurringWeaknessDiscoveryService(
                occurrenceRepository = occurrenceRepository,
                snapshotRepository = snapshotRepository,
                clusteringService = clusteringService,
            )
    }

    @Test
    fun `cancellation wins race against worker completion and prevents completion mutation`() {
        val job = service.createRunningJob(testAccount)
        val cancelHoldingLock = CountDownLatch(1)
        val workerStarted = CountDownLatch(1)

        withExecutor { executor ->
            val cancelFuture =
                executor.submit(
                    Callable {
                        synchronized(job) {
                            cancelHoldingLock.countDown()
                            workerStarted.await(5, TimeUnit.SECONDS)
                            service.cancelJob(job.jobId, testAccount)
                        }
                    },
                )

            val workerFuture =
                executor.submit(
                    Callable {
                        cancelHoldingLock.await(5, TimeUnit.SECONDS)
                        workerStarted.countDown()
                        service.completeJobForTesting(job)
                    },
                )

            val cancelResponse = cancelFuture.get(5, TimeUnit.SECONDS)
            workerFuture.get(5, TimeUnit.SECONDS)

            assertEquals(DiscoveryJobStatus.CANCELLED.name, cancelResponse.status)
            assertEquals(DiscoveryJobStatus.CANCELLED, job.status)
            assertEquals(DiscoveryStage.CANCELLED, job.stage)
        }
    }

    @Test
    fun `cancellation wins race against worker failure and prevents failure mutation`() {
        val job = service.createRunningJob(testAccount)
        val cancelHoldingLock = CountDownLatch(1)
        val workerStarted = CountDownLatch(1)

        withExecutor { executor ->
            val cancelFuture =
                executor.submit(
                    Callable {
                        synchronized(job) {
                            cancelHoldingLock.countDown()
                            workerStarted.await(5, TimeUnit.SECONDS)
                            service.cancelJob(job.jobId, testAccount)
                        }
                    },
                )

            val workerFuture =
                executor.submit(
                    Callable {
                        cancelHoldingLock.await(5, TimeUnit.SECONDS)
                        workerStarted.countDown()
                        service.failJobForTesting(job, "Late failure")
                    },
                )

            val cancelResponse = cancelFuture.get(5, TimeUnit.SECONDS)
            workerFuture.get(5, TimeUnit.SECONDS)

            assertEquals(DiscoveryJobStatus.CANCELLED.name, cancelResponse.status)
            assertEquals(DiscoveryJobStatus.CANCELLED, job.status)
            assertEquals(DiscoveryStage.CANCELLED, job.stage)
            assertNull(job.errorMessage)
        }
    }

    @Test
    fun `worker completion wins race against cancellation and prevents cancellation overwrite`() {
        val job = service.createRunningJob(testAccount)
        val workerHoldingLock = CountDownLatch(1)
        val cancelStarted = CountDownLatch(1)

        withExecutor { executor ->
            val workerFuture =
                executor.submit(
                    Callable {
                        synchronized(job) {
                            workerHoldingLock.countDown()
                            cancelStarted.await(5, TimeUnit.SECONDS)
                            service.completeJobForTesting(job)
                        }
                    },
                )

            val cancelFuture =
                executor.submit(
                    Callable {
                        workerHoldingLock.await(5, TimeUnit.SECONDS)
                        cancelStarted.countDown()
                        service.cancelJob(job.jobId, testAccount)
                    },
                )

            workerFuture.get(5, TimeUnit.SECONDS)
            // Losing the race to completion is a no-op success that reports the terminal state (#828).
            assertEquals(DiscoveryJobStatus.COMPLETED.name, cancelFuture.get(5, TimeUnit.SECONDS).status)

            assertEquals(DiscoveryJobStatus.COMPLETED, job.status)
            assertEquals(DiscoveryStage.COMPLETE, job.stage)
        }
    }

    @Test
    fun `worker failure wins race against cancellation and prevents cancellation overwrite`() {
        val job = service.createRunningJob(testAccount)
        val workerHoldingLock = CountDownLatch(1)
        val cancelStarted = CountDownLatch(1)

        withExecutor { executor ->
            val workerFuture =
                executor.submit(
                    Callable {
                        synchronized(job) {
                            workerHoldingLock.countDown()
                            cancelStarted.await(5, TimeUnit.SECONDS)
                            service.failJobForTesting(job, "Clustering crashed")
                        }
                    },
                )

            val cancelFuture =
                executor.submit(
                    Callable {
                        workerHoldingLock.await(5, TimeUnit.SECONDS)
                        cancelStarted.countDown()
                        service.cancelJob(job.jobId, testAccount)
                    },
                )

            workerFuture.get(5, TimeUnit.SECONDS)
            assertEquals(DiscoveryJobStatus.FAILED.name, cancelFuture.get(5, TimeUnit.SECONDS).status)

            assertEquals(DiscoveryJobStatus.FAILED, job.status)
            assertEquals(DiscoveryStage.FAILED, job.stage)
            assertEquals("Clustering crashed", job.errorMessage)
        }
    }

    @Test
    fun `unconstrained concurrent contention between cancellation and completion preserves terminal invariant`() {
        val job = service.createRunningJob(testAccount)
        val barrier = CyclicBarrier(2)

        withExecutor { executor ->
            val cancelFuture =
                executor.submit(
                    Callable {
                        barrier.await(5, TimeUnit.SECONDS)
                        service.cancelJob(job.jobId, testAccount)
                    },
                )

            val workerFuture =
                executor.submit(
                    Callable {
                        barrier.await(5, TimeUnit.SECONDS)
                        service.completeJobForTesting(job)
                    },
                )

            workerFuture.get(5, TimeUnit.SECONDS)
            assertTrue(job.status.isTerminal())

            if (job.status == DiscoveryJobStatus.CANCELLED) {
                assertEquals(DiscoveryStage.CANCELLED, job.stage)
                val response = cancelFuture.get(5, TimeUnit.SECONDS)
                assertEquals(DiscoveryJobStatus.CANCELLED.name, response.status)
            } else if (job.status == DiscoveryJobStatus.COMPLETED) {
                assertEquals(DiscoveryStage.COMPLETE, job.stage)
                assertEquals(DiscoveryJobStatus.COMPLETED.name, cancelFuture.get(5, TimeUnit.SECONDS).status)
            } else {
                fail("Unexpected job status after concurrent race: ${job.status}")
            }
        }
    }

    private fun <T> withExecutor(block: (ExecutorService) -> T): T {
        val executor = Executors.newFixedThreadPool(2)
        try {
            return block(executor)
        } finally {
            executor.shutdownNow()
            executor.awaitTermination(5, TimeUnit.SECONDS)
        }
    }

    private fun givenGeneration(
        type: ClusterType,
        failure: String? = null,
    ): UUID {
        val snapshot = PositionClusterSnapshot(accountId = testAccount.id, snapshotVersion = 1, clusterType = type)
        `when`(clusteringService.generateClusterSnapshot(testAccount.id, type, false)).thenReturn(
            if (failure == null) {
                CompletableFuture.completedFuture(snapshot)
            } else {
                CompletableFuture.failedFuture(IllegalStateException(failure))
            },
        )
        return snapshot.id
    }

    private fun runBoth(): RecurringDiscoveryJobResponse {
        val response = service.triggerDiscovery(testAccount, RecurringDiscoveryRequest())
        service.awaitJobCompletion(response.jobId, timeoutMs = 5000)
        return service.getJob(response.jobId)!!
    }

    @Test
    fun `triggerDiscovery with all attempted cluster types failing transitions to FAILED`() {
        givenGeneration(ClusterType.STRUCTURAL, "Structural clustering crashed")
        givenGeneration(ClusterType.DYNAMIC, "Dynamic clustering crashed")

        val job = runBoth()

        assertEquals(DiscoveryJobStatus.FAILED.name, job.status)
        assertEquals(DiscoveryStage.FAILED.name, job.stage)
        assertTrue(job.errorMessage!!.contains("Structural clustering crashed"))
        assertEquals(ClusterType.entries.toList(), job.failedClusterTypes)
        assertNull(job.warningMessage)
    }

    @Test
    fun `triggerDiscovery with structural failure and dynamic success promotes dynamic with a warning`() {
        givenGeneration(ClusterType.STRUCTURAL, "Structural clustering error")
        val dynamic = givenGeneration(ClusterType.DYNAMIC)

        val job = runBoth()

        assertEquals(DiscoveryJobStatus.COMPLETED.name, job.status)
        assertNull(job.errorMessage)
        assertEquals("Partial discovery: structural clustering failed; dynamic clusters refreshed.", job.warningMessage)
        assertEquals(listOf(ClusterType.STRUCTURAL), job.failedClusterTypes)
        verify(clusteringService).promoteSnapshots(listOf(dynamic))
    }
}
