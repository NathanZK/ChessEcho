package com.chessprobe.integration.service

import com.chessprobe.domain.AppUser
import com.chessprobe.domain.ChessAccount
import com.chessprobe.dto.TrainingAttemptRequest
import com.chessprobe.repository.AppUserRepository
import com.chessprobe.repository.ChessAccountRepository
import com.chessprobe.service.PuzzleSubmissionConflictException
import com.chessprobe.service.TrainingAttemptService
import com.chessprobe.service.auth.AuthenticatedPrincipal
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.assertThrows
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.test.context.SpringBootTest
import org.springframework.jdbc.core.JdbcTemplate
import org.springframework.test.context.DynamicPropertyRegistry
import org.springframework.test.context.DynamicPropertySource
import org.testcontainers.containers.PostgreSQLContainer
import org.testcontainers.junit.jupiter.Container
import org.testcontainers.junit.jupiter.Testcontainers
import java.util.UUID
import java.util.concurrent.Callable
import java.util.concurrent.Executors
import kotlin.test.assertEquals

private const val FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"

/** #862: a client-chosen attempt id never lets one owner overwrite another owner's training attempt. */
@SpringBootTest
@Testcontainers
class TrainingAttemptOwnershipPostgresIntegrationTest {
    @Autowired private lateinit var service: TrainingAttemptService

    @Autowired private lateinit var users: AppUserRepository

    @Autowired private lateinit var accounts: ChessAccountRepository

    @Autowired private lateinit var jdbc: JdbcTemplate

    private fun principal(): AuthenticatedPrincipal =
        AuthenticatedPrincipal(users.saveAndFlush(AppUser(email = "${UUID.randomUUID()}@example.test")).id, devPrincipal = false)

    private fun account(): ChessAccount =
        accounts.saveAndFlush(ChessAccount(platform = "CHESS_COM", username = UUID.randomUUID().toString()))

    private fun request(
        attemptId: UUID,
        accountId: UUID?,
        outcome: String = "SUBMITTED",
        elapsedMs: Long = 2_000,
    ) = TrainingAttemptRequest(
        attemptId = attemptId,
        puzzleId = "puzzle-1",
        solved = true,
        fen = FEN,
        playerColor = "WHITE",
        mode = "STOPWATCH",
        elapsedMs = elapsedMs,
        outcome = outcome,
        accountId = accountId,
    )

    private fun storedRows(attemptId: UUID): List<Map<String, Any?>> =
        jdbc.queryForList(
            "SELECT app_user_id, chess_account_id, outcome, elapsed_ms FROM training_attempt WHERE id = ?",
            attemptId,
        )

    @Test
    fun `another user's attempt id is rejected and the stored row is unchanged`() {
        val victim = principal()
        val victimAccount = account()
        val attemptId = UUID.randomUUID()
        service.submitAttempt(victim, request(attemptId, victimAccount.id))
        val before = storedRows(attemptId)

        assertThrows<PuzzleSubmissionConflictException> {
            service.submitAttempt(principal(), request(attemptId, account().id, outcome = "CANCELLED", elapsedMs = 9))
        }

        assertEquals(before, storedRows(attemptId))
        assertEquals(victim.appUserId, before.single()["app_user_id"])
    }

    @Test
    fun `the owner's attempt id under a different account is rejected and the stored row is unchanged`() {
        val owner = principal()
        val attemptId = UUID.randomUUID()
        service.submitAttempt(owner, request(attemptId, account().id))
        val before = storedRows(attemptId)

        assertThrows<PuzzleSubmissionConflictException> {
            service.submitAttempt(owner, request(attemptId, account().id, outcome = "CANCELLED", elapsedMs = 9))
        }

        assertEquals(before, storedRows(attemptId))
    }

    @Test
    fun `a guest cannot overwrite an authenticated user's attempt`() {
        val attemptId = UUID.randomUUID()
        service.submitAttempt(principal(), request(attemptId, account().id))
        val before = storedRows(attemptId)

        assertThrows<PuzzleSubmissionConflictException> {
            service.submitAttempt(null, request(attemptId, accountId = null, outcome = "CANCELLED"))
        }

        assertEquals(before, storedRows(attemptId))
    }

    @Test
    fun `the owner replaying an attempt id gets the stored attempt back unchanged`() {
        val owner = principal()
        val ownerAccount = account()
        val attemptId = UUID.randomUUID()
        val first = service.submitAttempt(owner, request(attemptId, ownerAccount.id))
        val before = storedRows(attemptId)

        val replay = service.submitAttempt(owner, request(attemptId, ownerAccount.id, outcome = "CANCELLED", elapsedMs = 9))

        assertEquals(attemptId, first.attemptId)
        assertEquals(first, replay)
        assertEquals(before, storedRows(attemptId))
    }

    @Test
    fun `concurrent owner replays of one attempt id all succeed with a single stored row`() {
        val owner = principal()
        val ownerAccount = account()
        val attemptId = UUID.randomUUID()
        val executor = Executors.newFixedThreadPool(4)
        try {
            val results =
                executor.invokeAll(List(8) { Callable { service.submitAttempt(owner, request(attemptId, ownerAccount.id)) } })
            results.forEach { assertEquals(attemptId, it.get().attemptId) }
        } finally {
            executor.shutdownNow()
        }

        assertEquals(1, storedRows(attemptId).size)
    }

    companion object {
        @Container @JvmField
        val postgres = PostgreSQLContainer<Nothing>("postgres:16-alpine")

        @JvmStatic @DynamicPropertySource
        fun properties(registry: DynamicPropertyRegistry) {
            registry.add("spring.datasource.url", postgres::getJdbcUrl)
            registry.add("spring.datasource.username", postgres::getUsername)
            registry.add("spring.datasource.password", postgres::getPassword)
            registry.add("spring.jpa.hibernate.ddl-auto") { "validate" }
            registry.add("spring.flyway.enabled") { true }
        }
    }
}
