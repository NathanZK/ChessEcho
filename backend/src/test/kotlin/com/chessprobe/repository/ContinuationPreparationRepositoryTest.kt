package com.chessprobe.repository

import com.chessprobe.domain.ChessAccount
import com.chessprobe.domain.Position
import com.chessprobe.domain.clustering.PositionContinuationStatus
import com.chessprobe.testsupport.AbstractContinuationPreparationTest
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.springframework.data.domain.PageRequest
import java.time.Instant

/** #908: seeding of PENDING artifacts, claiming them, and the counts behind preparation progress (PostgreSQL). */
class ContinuationPreparationRepositoryTest : AbstractContinuationPreparationTest() {
    private val now = Instant.now()

    private fun seed(account: ChessAccount) =
        transactionTemplate.execute {
            artifactRepository.seedPendingForAccount(account.id, configHash, now)
        }

    @Test
    fun `seeding creates a leaseless PENDING row for each position of the account and nothing else`() {
        val mine = newAccount()
        val other = newAccount()
        val p1 = play(mine)
        val p2 = play(mine)
        val p3 = play(other)

        assertEquals(2, seed(mine))

        val rows = artifactRepository.findByPositionIdInAndConfigHash(setOf(p1.id, p2.id, p3.id), configHash)
        assertEquals(setOf(p1.id, p2.id), rows.map { it.positionId }.toSet())
        rows.forEach {
            assertEquals(PositionContinuationStatus.PENDING, it.status)
            assertNull(it.leaseToken)
            assertNull(it.leaseExpiresAt)
            assertEquals(0, it.retryCount)
        }
    }

    @Test
    fun `seeding is idempotent and leaves rows in any status, and rows of another hash, untouched`() {
        val mine = newAccount()
        val completed = play(mine)
        val failed = play(mine)
        val onlyOtherHash = play(mine)
        artifact(completed, PositionContinuationStatus.COMPLETED)
        artifact(failed, PositionContinuationStatus.FAILED, retryCount = 3)
        artifact(onlyOtherHash, PositionContinuationStatus.COMPLETED, hash = "hash-other")

        assertEquals(1, seed(mine))
        assertEquals(0, seed(mine))

        val byPosition =
            artifactRepository
                .findByPositionIdInAndConfigHash(
                    setOf(completed.id, failed.id, onlyOtherHash.id),
                    configHash,
                ).associateBy {
                    it.positionId
                }
        assertEquals(PositionContinuationStatus.COMPLETED, byPosition.getValue(completed.id).status)
        assertEquals(PositionContinuationStatus.FAILED, byPosition.getValue(failed.id).status)
        assertEquals(PositionContinuationStatus.PENDING, byPosition.getValue(onlyOtherHash.id).status)
        assertEquals(
            PositionContinuationStatus.COMPLETED,
            artifactRepository.findByPositionIdAndConfigHash(onlyOtherHash.id, "hash-other")?.status,
        )
    }

    @Test
    fun `a seeded row is claimable without using a retry, and a stale or failed row uses one`() {
        val mine = newAccount()
        val seeded = play(mine)
        val stale = play(mine)
        val failed = play(mine)
        seed(mine)
        jdbcTemplate.update("DELETE FROM position_continuation_artifact WHERE position_id IN (?, ?)", stale.id, failed.id)
        artifact(stale, PositionContinuationStatus.PENDING, leaseExpiresAt = now.minusSeconds(5))
        artifact(failed, PositionContinuationStatus.FAILED)

        fun claim(position: Position) =
            transactionTemplate.execute {
                artifactRepository.reclaimStaleOrFailed(position.id, configHash, "token", now.plusSeconds(60), maxRetries = 3, now = now)
            }

        assertEquals(1, claim(seeded))
        assertEquals(1, claim(stale))
        assertEquals(1, claim(failed))

        fun retries(position: Position) = artifactRepository.findByPositionIdAndConfigHash(position.id, configHash)?.retryCount
        assertEquals(0, retries(seeded))
        assertEquals(1, retries(stale))
        assertEquals(1, retries(failed))
        assertEquals(0, claim(seeded), "now actively leased")
    }

    @Test
    fun `the recovery sweep finds a seeded leaseless PENDING row`() {
        val mine = newAccount()
        val seeded = play(mine)
        seed(mine)

        val eligible = positionRepository.findEligiblePositionsForContinuation(configHash, now, 3, PageRequest.of(0, 100))

        assertTrue(seeded.id in eligible.map { it.id })
    }

    @Test
    fun `pending ids of an account are its PENDING rows only`() {
        val mine = newAccount()
        val pending = play(mine)
        val done = play(mine)
        val failed = play(mine)
        artifact(pending, PositionContinuationStatus.PENDING)
        artifact(done, PositionContinuationStatus.COMPLETED)
        artifact(failed, PositionContinuationStatus.FAILED)

        assertEquals(listOf(pending.id), artifactRepository.findPendingPositionIdsForAccount(mine.id, configHash))
    }

    @Test
    fun `counts separate prepared, final failures and rows, and ignore other hashes and accounts`() {
        val mine = newAccount()
        val other = newAccount()
        val done = play(mine)
        val retryable = play(mine)
        val exhausted = play(mine)
        val crashed = play(mine)
        val live = play(mine)
        val noRow = play(mine)
        val foreign = play(other)
        artifact(done, PositionContinuationStatus.COMPLETED)
        artifact(retryable, PositionContinuationStatus.FAILED, retryCount = 2)
        artifact(exhausted, PositionContinuationStatus.FAILED, retryCount = 3)
        artifact(crashed, PositionContinuationStatus.PENDING, retryCount = 3, leaseExpiresAt = now.minusSeconds(1))
        artifact(live, PositionContinuationStatus.PENDING, retryCount = 3, leaseExpiresAt = now.plusSeconds(30))
        artifact(noRow, PositionContinuationStatus.COMPLETED, hash = "hash-other")
        artifact(foreign, PositionContinuationStatus.COMPLETED)

        val counts = artifactRepository.countPreparation(mine.id, configHash, maxRetries = 3, now = now)

        assertEquals(1, counts.prepared)
        assertEquals(2, counts.failedFinal)
        assertEquals(5, counts.withRow)
    }
}
