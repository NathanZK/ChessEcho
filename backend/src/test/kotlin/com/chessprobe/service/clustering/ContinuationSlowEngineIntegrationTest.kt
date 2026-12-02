package com.chessprobe.service.clustering

import com.chessprobe.AbstractIntegrationTest
import com.chessprobe.config.PositionClusteringProperties
import com.chessprobe.domain.ChessAccount
import com.chessprobe.domain.Position
import com.chessprobe.domain.clustering.PositionContinuationArtifact
import com.chessprobe.domain.clustering.PositionContinuationStatus
import com.chessprobe.domain.continuation.TerminationReason
import com.chessprobe.repository.GameRepository
import com.chessprobe.repository.PositionOccurrenceRepository
import com.chessprobe.repository.PositionRepository
import com.chessprobe.repository.clustering.PositionContinuationArtifactRepository
import com.chessprobe.service.StockfishService
import com.chessprobe.testsupport.DelayedFakeEngine
import com.chessprobe.testsupport.WeaknessTestFixtures
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNotEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.test.context.TestConfiguration
import org.springframework.context.annotation.Bean
import org.springframework.context.annotation.Primary
import java.util.UUID
import java.util.concurrent.TimeUnit

/**
 * #929: with the default allowance a slow engine (every search answers only after 300 ms, longer than the old
 * fixed 250 ms) still prepares every position; none ends FAILED with a TIMEOUT.
 */
class ContinuationSlowEngineIntegrationTest : AbstractIntegrationTest() {
    /** A real [StockfishService] whose engine process is a double that sleeps before every answer. */
    @TestConfiguration
    class SlowEngineConfig {
        @Bean
        @Primary
        fun slowStockfishService(): StockfishService = StockfishService(processStarter = DelayedFakeEngine(goDelayMs = 300).processStarter)
    }

    @Autowired
    private lateinit var coordinator: DynamicContinuationCoordinator

    @Autowired
    private lateinit var positionRepository: PositionRepository

    @Autowired
    private lateinit var gameRepository: GameRepository

    @Autowired
    private lateinit var occurrenceRepository: PositionOccurrenceRepository

    @Autowired
    private lateinit var artifactRepository: PositionContinuationArtifactRepository

    private var account: ChessAccount? = null

    @AfterEach
    fun cleanUp() {
        account?.let { cleanTenantData(accountId = it.id) }
    }

    @Test
    fun `a slowed engine completes every position under the default allowance`() {
        val testAccount = createTestAccount().also { account = it }
        val fens =
            listOf(
                "4k3/8/8/8/8/8/6P1/R3K3 w - - 0 1",
                "4k3/8/8/8/8/7P/8/R3K3 w - - 0 1",
                "4k3/8/8/8/8/8/7P/R3K3 w - - 0 1",
            )
        val positionIds = fens.map { seedPositionPlayedBy(testAccount, it).id }.toSet()

        coordinator.enqueuePositions(positionIds)
        val artifacts = awaitTerminalArtifacts(positionIds)

        artifacts.forEach { artifact ->
            assertEquals(PositionContinuationStatus.COMPLETED, artifact.status, "artifact error: ${artifact.errorMessage}")
            assertNotEquals(TerminationReason.TIMEOUT, artifact.terminationReason)
        }
    }

    @Test
    fun `a nominal search that runs out of time is stored FAILED with TIMEOUT and a message`() {
        val testAccount = createTestAccount().also { account = it }
        val position = seedPositionPlayedBy(testAccount, "4k3/8/8/8/8/8/6P1/R3K3 w - - 0 1")
        val tooSlow =
            DynamicContinuationCoordinator(
                artifactRepository = artifactRepository,
                positionRepository = positionRepository,
                stockfishService = StockfishService(processStarter = DelayedFakeEngine(goDelayMs = 1500).processStarter),
                properties = PositionClusteringProperties(),
                transactionTemplate = transactionTemplate,
                precomputeTimeoutMs = 100,
                engineDigestProvider = { "digest-" + UUID.randomUUID() },
            )
        try {
            val stored = tooSlow.getOrComputeContinuation(position)

            assertEquals(PositionContinuationStatus.FAILED, stored.status)
            assertEquals(TerminationReason.TIMEOUT, stored.terminationReason)
            assertTrue(stored.errorMessage.orEmpty().contains("Nominal search aborted"))
        } finally {
            tooSlow.destroy()
            jdbcTemplate.update("DELETE FROM position_continuation_artifact WHERE config_hash = ?", tooSlow.defaultConfigHash)
        }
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
        const val AWAIT_SECONDS = 60L
        const val POLL_MILLIS = 100L
    }
}
