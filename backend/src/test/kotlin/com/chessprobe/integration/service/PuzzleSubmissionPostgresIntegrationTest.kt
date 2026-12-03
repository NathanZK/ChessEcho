package com.chessprobe.integration.service

import com.chessprobe.domain.AppUser
import com.chessprobe.domain.ChessAccount
import com.chessprobe.domain.Game
import com.chessprobe.domain.Position
import com.chessprobe.domain.PositionOccurrence
import com.chessprobe.domain.SchedulingEventType
import com.chessprobe.dto.PuzzleEventRequest
import com.chessprobe.repository.AppUserRepository
import com.chessprobe.repository.ChessAccountRepository
import com.chessprobe.repository.GameRepository
import com.chessprobe.repository.PositionOccurrenceRepository
import com.chessprobe.repository.PositionRepository
import com.chessprobe.repository.PuzzleSchedulingEventRepository
import com.chessprobe.service.PuzzleSubmissionConflictException
import com.chessprobe.service.PuzzleSubmissionService
import com.chessprobe.service.auth.AuthenticatedPrincipal
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.assertThrows
import org.junit.jupiter.params.ParameterizedTest
import org.junit.jupiter.params.provider.EnumSource
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.test.context.SpringBootTest
import org.springframework.dao.DataIntegrityViolationException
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

@SpringBootTest
@Testcontainers
class PuzzleSubmissionPostgresIntegrationTest {
    @Autowired private lateinit var jdbc: JdbcTemplate

    @Autowired private lateinit var service: PuzzleSubmissionService

    @Autowired private lateinit var users: AppUserRepository

    @Autowired private lateinit var accounts: ChessAccountRepository

    @Autowired private lateinit var positions: PositionRepository

    @Autowired private lateinit var games: GameRepository

    @Autowired private lateinit var occurrences: PositionOccurrenceRepository

    @Autowired private lateinit var events: PuzzleSchedulingEventRepository

    private fun fixture(): Triple<AppUser, ChessAccount, Position> {
        val user = users.saveAndFlush(AppUser(email = "${UUID.randomUUID()}@example.test"))
        val account = accounts.saveAndFlush(ChessAccount(platform = "CHESS_COM", username = UUID.randomUUID().toString()))
        val position = positions.saveAndFlush(Position(hash = UUID.randomUUID().toString(), fen = "fixture"))
        val game = games.saveAndFlush(Game(chessAccount = account, platformGameId = UUID.randomUUID().toString(), pgn = "1. e4"))
        occurrences.saveAndFlush(
            PositionOccurrence(
                game = game,
                chessAccount = account,
                position = position,
                plyNumber = 1,
                movePlayed = "e4",
                playerColor = "WHITE",
            ),
        )
        return Triple(user, account, position)
    }

    /** The submitted answers stored as scheduling events. */
    private data class Answers(
        val solved: Int,
        val failed: Int,
    )

    private fun answers(
        principal: AuthenticatedPrincipal,
        account: ChessAccount,
        position: Position,
    ): Answers {
        fun stored(type: SchedulingEventType) =
            jdbc.queryForObject(
                "SELECT count(*) FROM puzzle_scheduling_event " +
                    "WHERE app_user_id = ? AND chess_account_id = ? AND position_id = ? AND event_type = ?",
                Int::class.java,
                principal.appUserId,
                account.id,
                position.id,
                type.name,
            )!!
        return Answers(stored(SchedulingEventType.SOLVED), stored(SchedulingEventType.FAILED))
    }

    @Test
    fun `replay is one answer and fresh identities increment regardless of outcome`() {
        val (user, account, position) = fixture()
        val principal = AuthenticatedPrincipal(user.id, false)
        val request = PuzzleEventRequest(position.id, "WHITE", SchedulingEventType.FAILED, account.id, UUID.randomUUID(), "d4")
        service.record(request, principal)
        service.record(request, principal)
        assertEquals(Answers(0, 1), answers(principal, account, position))
        val solved = request.copy(submissionId = UUID.randomUUID(), eventType = SchedulingEventType.SOLVED, submittedMove = "e4")
        service.record(solved, principal)
        service.record(solved, principal)
        assertEquals(Answers(1, 1), answers(principal, account, position))
        assertThrows<PuzzleSubmissionConflictException> { service.record(request.copy(submittedMove = "Nf3"), principal) }
        assertThrows<PuzzleSubmissionConflictException> { service.record(request.copy(eventType = SchedulingEventType.SOLVED), principal) }
        assertEquals(Answers(1, 1), answers(principal, account, position))
    }

    @ParameterizedTest
    @EnumSource(value = SchedulingEventType::class, names = ["SOLVED", "FAILED"])
    fun `concurrent identical delivery inserts exactly one submission`(outcome: SchedulingEventType) {
        val (user, account, position) = fixture()
        val principal = AuthenticatedPrincipal(user.id, false)
        val request = PuzzleEventRequest(position.id, "WHITE", outcome, account.id, UUID.randomUUID(), "e4")
        val executor = Executors.newFixedThreadPool(4)
        try {
            val results = executor.invokeAll(List(8) { Callable { service.record(request, principal) } })
            results.forEach { assertEquals(request.submissionId, it.get().submissionId) }
        } finally {
            executor.shutdownNow()
        }

        val expected = if (outcome == SchedulingEventType.SOLVED) Answers(1, 0) else Answers(0, 1)
        assertEquals(expected, answers(principal, account, position))
    }

    @Test
    fun `identical fresh answers are separate and account outcome counts remain isolated`() {
        val (user, account, position) = fixture()
        val (_, secondAccount, secondPosition) = fixture()
        val principal = AuthenticatedPrincipal(user.id, false)
        val request = PuzzleEventRequest(position.id, "WHITE", SchedulingEventType.SOLVED, account.id, UUID.randomUUID(), "e4")
        assertEquals(Answers(0, 0), answers(principal, account, position))
        service.record(request, principal)
        service.record(request.copy(submissionId = UUID.randomUUID()), principal)
        service.record(
            request.copy(submissionId = UUID.randomUUID(), accountId = secondAccount.id, positionId = secondPosition.id),
            principal,
        )
        assertEquals(Answers(2, 0), answers(principal, account, position))
        assertEquals(Answers(1, 0), answers(principal, secondAccount, secondPosition))
    }

    @Test
    fun `database rejects malformed identified rows`() {
        val (user, account, position) = fixture()
        val source = occurrences.findByChessAccountIdAndPlayerColorAndPositionIdIn(account.id, "WHITE", listOf(position.id)).first().id
        val invalid =
            listOf(
                listOf(user.id, "SOLVED", null, UUID.randomUUID(), null),
                listOf(user.id, "SOLVED", null, null, "e4"),
                listOf(user.id, "SOLVED", null, UUID.randomUUID(), " "),
                listOf(null, "SOLVED", null, UUID.randomUUID(), "e4"),
                listOf(user.id, "GAME_MISTAKE", null, UUID.randomUUID(), "e4"),
                listOf(user.id, "SOLVED", source, UUID.randomUUID(), "e4"),
            )
        invalid.forEach { values ->
            assertThrows<DataIntegrityViolationException> {
                jdbc.update(
                    """
                    INSERT INTO puzzle_scheduling_event
                        (id, app_user_id, chess_account_id, position_id, player_color, event_type,
                         position_occurrence_id, submission_id, submitted_move)
                    VALUES (?, ?, ?, ?, 'WHITE', ?, ?, ?, ?)
                    """.trimIndent(),
                    UUID.randomUUID(),
                    values[0],
                    account.id,
                    position.id,
                    values[1],
                    values[2],
                    values[3],
                    values[4],
                )
            }
        }
    }

    @Test
    fun `invalid answer and missing occurrence never add history`() {
        val (user, account, position) = fixture()
        val principal = AuthenticatedPrincipal(user.id, false)
        val valid = PuzzleEventRequest(position.id, "WHITE", SchedulingEventType.SOLVED, account.id, UUID.randomUUID(), "e4")
        listOf(
            valid.copy(submittedMove = " "),
            valid.copy(submittedMove = " e4"),
            valid.copy(eventType = SchedulingEventType.GAME_MISTAKE),
            valid.copy(playerColor = "BOTH"),
        ).forEach { request -> assertThrows<IllegalArgumentException> { service.record(request, principal) } }
        assertThrows<NoSuchElementException> { service.record(valid.copy(positionId = UUID.randomUUID()), principal) }
        assertEquals(Answers(0, 0), answers(principal, account, position))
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
