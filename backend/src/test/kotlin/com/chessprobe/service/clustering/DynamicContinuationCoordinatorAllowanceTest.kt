package com.chessprobe.service.clustering

import com.chessprobe.domain.clustering.TacticalResolutionStatus
import com.chessprobe.domain.continuation.TerminationReason
import com.chessprobe.service.StockfishService
import com.chessprobe.testsupport.DelayedFakeEngine
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNotEquals
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Test

/** #929: the precompute search allowance is configurable and part of the configuration hash. */
class DynamicContinuationCoordinatorAllowanceTest {
    private val rootFen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"
    private val created = mutableListOf<DynamicContinuationCoordinator>()

    private fun coordinatorWith(
        allowanceMs: Long,
        engineDelayMs: Long = 400,
    ): DynamicContinuationCoordinator =
        testCoordinator(
            StockfishService(processStarter = DelayedFakeEngine(engineDelayMs).processStarter),
            precomputeTimeoutMs = allowanceMs,
        ).also { created += it }

    @AfterEach
    fun shutDown() = created.forEach { it.destroy() }

    @Test
    fun `a search slower than the allowance times out and fails operationally`() {
        val result = coordinatorWith(allowanceMs = 100).resolveTacticalContinuation(rootFen, listOf("e2e4"), achievedDepth = 10)

        assertEquals(TerminationReason.TIMEOUT, result.terminationReason)
        assertEquals(TacticalResolutionStatus.OPERATIONAL_FAILURE, result.resolutionStatus)
    }

    @Test
    fun `the same search completes under a larger allowance`() {
        val result = coordinatorWith(allowanceMs = 5000).resolveTacticalContinuation(rootFen, listOf("e2e4"), achievedDepth = 10)

        assertNotEquals(TerminationReason.TIMEOUT, result.terminationReason)
        assertNotEquals(TerminationReason.ENGINE_ERROR, result.terminationReason)
        assertNotEquals(TacticalResolutionStatus.OPERATIONAL_FAILURE, result.resolutionStatus)
    }

    @Test
    fun `the nominal search gets four times the allowance`() {
        val fast = coordinatorWith(allowanceMs = 5000).resolveTacticalContinuation(rootFen)
        assertEquals(10, fast.achievedDepth)
        val aborted =
            assertThrows(
                NominalSearchAbortedException::class.java,
            ) { coordinatorWith(allowanceMs = 50).resolveTacticalContinuation(rootFen) }
        assertEquals(TerminationReason.TIMEOUT, aborted.terminationReason)
    }

    @Test
    fun `a different allowance gives a different configuration hash`() {
        assertNotEquals(coordinatorWith(100).defaultConfigHash, coordinatorWith(200).defaultConfigHash)
        assertEquals(coordinatorWith(100).defaultConfigHash, coordinatorWith(100).defaultConfigHash)
    }

    @Test
    fun `the default allowance is the documented default and matches computeConfigHash defaults`() {
        val defaulted = coordinatorWith(DynamicContinuationCoordinator.DEFAULT_PRECOMPUTE_TIMEOUT_MS)

        assertEquals(DynamicContinuationCoordinator.computeConfigHash(engineDigest = "digest"), defaulted.defaultConfigHash)
    }

    @Test
    fun `an allowance that cannot fit the lease is rejected at construction`() {
        assertThrows(IllegalArgumentException::class.java) { coordinatorWith(0) }
        assertThrows(IllegalArgumentException::class.java) { coordinatorWith(10_000) }
    }
}
