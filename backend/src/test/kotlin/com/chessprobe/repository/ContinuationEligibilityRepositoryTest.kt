package com.chessprobe.repository

import com.chessprobe.domain.Position
import com.chessprobe.domain.clustering.PositionContinuationArtifact
import com.chessprobe.domain.clustering.PositionContinuationStatus
import com.chessprobe.repository.clustering.PositionContinuationArtifactRepository
import org.junit.jupiter.api.Test
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.test.autoconfigure.orm.jpa.DataJpaTest
import org.springframework.data.domain.PageRequest
import org.springframework.test.context.ActiveProfiles
import java.time.Instant
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/**
 * #803: the continuation recovery sweep must only recover positions someone already
 * requested (an artifact exists), never freshly imported positions.
 */
@DataJpaTest
@ActiveProfiles("test")
class ContinuationEligibilityRepositoryTest {
    @Autowired
    private lateinit var positionRepository: PositionRepository

    @Autowired
    private lateinit var artifactRepository: PositionContinuationArtifactRepository

    private val configHash = "sha256:test-803"
    private val now = Instant.now()

    private fun eligibleIds() =
        positionRepository
            .findEligiblePositionsForContinuation(configHash, now, maxRetries = 3, pageable = PageRequest.of(0, 100))
            .map { it.id }

    @Test
    fun `a freshly imported position without an artifact is not eligible`() {
        val imported = positionRepository.saveAndFlush(Position(hash = "803-imported", fen = "8/8/8/8/8/8/8/K6k w - - 0 1"))

        assertTrue(imported.id !in eligibleIds())
    }

    @Test
    fun `a requested position whose PENDING lease expired is eligible`() {
        val requested = positionRepository.saveAndFlush(Position(hash = "803-requested", fen = "8/8/8/8/8/8/8/K5k1 w - - 0 1"))
        artifactRepository.saveAndFlush(
            PositionContinuationArtifact(
                positionId = requested.id,
                configHash = configHash,
                status = PositionContinuationStatus.PENDING,
                leaseExpiresAt = now.minusSeconds(60),
            ),
        )

        assertEquals(listOf(requested.id), eligibleIds().filter { it == requested.id })
    }
}
