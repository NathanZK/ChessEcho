package com.chessprobe.testsupport

import com.chessprobe.AbstractIntegrationTest
import com.chessprobe.domain.ChessAccount
import com.chessprobe.domain.Position
import com.chessprobe.domain.clustering.PositionContinuationArtifact
import com.chessprobe.domain.clustering.PositionContinuationStatus
import com.chessprobe.domain.clustering.TacticalResolutionStatus
import com.chessprobe.domain.continuation.TerminationReason
import com.chessprobe.repository.GameRepository
import com.chessprobe.repository.PositionOccurrenceRepository
import com.chessprobe.repository.PositionRepository
import com.chessprobe.repository.clustering.PositionContinuationArtifactRepository
import org.junit.jupiter.api.AfterEach
import org.springframework.beans.factory.annotation.Autowired
import java.time.Instant
import java.util.UUID

/**
 * PostgreSQL base for tests of continuation seeding and preparation progress: accounts that played positions, artifact
 * rows under a throwaway [configHash] (so the real coordinator's worker never touches them), and their cleanup.
 */
abstract class AbstractContinuationPreparationTest : AbstractIntegrationTest() {
    @Autowired
    protected lateinit var artifactRepository: PositionContinuationArtifactRepository

    @Autowired
    protected lateinit var positionRepository: PositionRepository

    @Autowired
    protected lateinit var gameRepository: GameRepository

    @Autowired
    protected lateinit var occurrenceRepository: PositionOccurrenceRepository

    protected val configHash = "hash-" + UUID.randomUUID().toString().take(8)
    private val accounts = mutableListOf<ChessAccount>()

    @AfterEach
    fun cleanUpPreparationData() {
        jdbcTemplate.update("DELETE FROM position_continuation_artifact WHERE config_hash LIKE 'hash-%'")
        accounts.forEach { cleanTenantData(accountId = it.id) }
    }

    protected fun newAccount() = createTestAccount().also { accounts += it }

    /** A new position with the given [fen], played once by [account]. */
    protected fun play(
        account: ChessAccount,
        fen: String = "4k3/8/8/8/8/8/6P1/R3K3 w - - 0 1",
    ): Position {
        val position = positionRepository.save(WeaknessTestFixtures.createPosition(fen = fen))
        val game = gameRepository.save(WeaknessTestFixtures.createGame(account = account))
        occurrenceRepository.save(WeaknessTestFixtures.createOccurrence(game = game, position = position, account = account))
        return position
    }

    /** Saves an artifact row for [position] under [hash] (default [configHash]); a FAILED one is an operational failure. */
    protected fun artifact(
        position: Position,
        status: PositionContinuationStatus,
        retryCount: Int = 0,
        reason: TerminationReason? = null,
        leaseExpiresAt: Instant? = null,
        hash: String = configHash,
    ) = artifactRepository.save(
        PositionContinuationArtifact(
            positionId = position.id,
            configHash = hash,
            status = status,
            retryCount = retryCount,
            terminationReason = reason,
            leaseExpiresAt = leaseExpiresAt,
            resolutionStatus = if (status == PositionContinuationStatus.FAILED) TacticalResolutionStatus.OPERATIONAL_FAILURE else null,
        ),
    )
}
