package com.chessprobe.service

import com.chessprobe.domain.AppUser
import com.chessprobe.domain.ChessAccount
import com.chessprobe.domain.TrainingAttempt
import com.chessprobe.domain.TrainingAttemptMode
import com.chessprobe.domain.TrainingAttemptOutcome
import com.chessprobe.dto.TrainingAttemptRequest
import com.chessprobe.repository.TrainingAttemptRepository
import com.chessprobe.service.auth.AuthenticatedPrincipal
import com.chessprobe.service.auth.UnauthenticatedException
import com.chessprobe.service.similarity.FenPositionValidator
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Test
import org.mockito.kotlin.any
import org.mockito.kotlin.anyOrNull
import org.mockito.kotlin.mock
import org.mockito.kotlin.whenever
import java.util.Optional
import java.util.UUID

private const val FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"

class TrainingAttemptServiceTest {
    private val repository: TrainingAttemptRepository = mock()
    private val accountOwnershipService: AccountOwnershipService = mock()
    private val service = TrainingAttemptService(repository, accountOwnershipService, mock(), FenPositionValidator())
    private val stored = mutableMapOf<UUID, TrainingAttempt>()

    init {
        // In-memory stand-in for the insert-only repository contract: first insert wins, findById re-reads it.
        whenever(
            repository.insertIfAbsent(
                any(),
                any(),
                any(),
                any(),
                any(),
                any(),
                any(),
                anyOrNull(),
                anyOrNull(),
                any(),
                anyOrNull(),
                anyOrNull(),
                any(),
            ),
        ).thenAnswer { call ->
            val id = call.getArgument<UUID>(0)
            stored.putIfAbsent(
                id,
                TrainingAttempt(
                    id = id,
                    puzzleId = call.getArgument(1),
                    positionHash = call.getArgument(2),
                    playerColor = call.getArgument(3),
                    solved = call.getArgument(4),
                    hintUsed = call.getArgument(5),
                    mode = TrainingAttemptMode.valueOf(call.getArgument(6)),
                    elapsedMs = call.getArgument(7),
                    allowedMs = call.getArgument(8),
                    outcome = TrainingAttemptOutcome.valueOf(call.getArgument(9)),
                    chessAccount =
                        call.getArgument<UUID?>(10)?.let { ChessAccount(id = it, platform = "CHESS_COM", username = "player") },
                    appUser = call.getArgument<UUID?>(11)?.let { AppUser(id = it) },
                    createdAt = call.getArgument(12),
                ),
            )
            1
        }
        whenever(repository.findById(any())).thenAnswer { Optional.ofNullable(stored[it.getArgument(0)]) }
    }

    @Test
    fun `rejects negative elapsed duration`() {
        val request =
            TrainingAttemptRequest(
                attemptId = UUID.randomUUID(),
                puzzleId = "puzzle-1",
                solved = true,
                fen = FEN,
                playerColor = "WHITE",
                mode = "STOPWATCH",
                elapsedMs = -1,
                allowedMs = null,
                outcome = "SUBMITTED",
            )

        assertThrows(IllegalArgumentException::class.java) {
            service.submit(request, null)
        }
    }

    @Test
    fun `persists a valid submitted attempt`() {
        val attemptId = UUID.randomUUID()
        val request =
            TrainingAttemptRequest(
                attemptId = attemptId,
                puzzleId = "puzzle-1",
                solved = true,
                fen = FEN,
                playerColor = "WHITE",
                mode = "STOPWATCH",
                elapsedMs = 2_500,
                allowedMs = null,
                outcome = "SUBMITTED",
            )
        val response = service.submit(request, null)
        val attempt = checkNotNull(stored[attemptId])

        assertEquals(attemptId, response.attemptId)
        assertEquals(2_500L, response.elapsedMs)
        assertEquals("SUBMITTED", response.outcome)
        assertEquals(null, attempt.appUser)
        assertEquals(null, attempt.chessAccount)
    }

    @Test
    fun `authenticated attempts are attributed to the principal and selected shared account`() {
        val attemptId = UUID.randomUUID()
        val accountId = UUID.randomUUID()
        val appUser = AppUser()
        val account = ChessAccount(id = accountId, platform = "CHESS_COM", username = "player")
        val principal = AuthenticatedPrincipal(appUser.id, devPrincipal = false)
        val request =
            TrainingAttemptRequest(
                attemptId = attemptId,
                puzzleId = "puzzle-1",
                solved = true,
                fen = FEN,
                playerColor = "WHITE",
                mode = "STOPWATCH",
                elapsedMs = 2_500,
                outcome = "SUBMITTED",
                accountId = accountId,
            )
        whenever(accountOwnershipService.resolveSharedAccount(accountId, principal)).thenReturn(account)
        service.submit(request, principal)

        val attempt = checkNotNull(stored[attemptId])
        assertEquals(appUser.id, attempt.appUser?.id)
        assertEquals(accountId, attempt.chessAccount?.id)
    }

    @Test
    fun `authenticated attempt on a stored position requires an account selection`() {
        val appUser = AppUser()
        val principal = AuthenticatedPrincipal(appUser.id, devPrincipal = false)
        val request =
            TrainingAttemptRequest(
                attemptId = UUID.randomUUID(),
                puzzleId = "puzzle-1",
                solved = true,
                positionId = UUID.randomUUID(),
                mode = "STOPWATCH",
                elapsedMs = 2_500,
                outcome = "SUBMITTED",
            )

        assertThrows(AccountSelectionRequiredException::class.java) {
            service.submit(request, principal)
        }
    }

    @Test
    fun `unauthenticated attempt cannot select a shared account`() {
        val accountId = UUID.randomUUID()
        val request =
            TrainingAttemptRequest(
                attemptId = UUID.randomUUID(),
                puzzleId = "puzzle-1",
                solved = true,
                fen = FEN,
                playerColor = "WHITE",
                mode = "STOPWATCH",
                elapsedMs = 2_500,
                outcome = "SUBMITTED",
                accountId = accountId,
            )
        whenever(accountOwnershipService.resolveSharedAccount(accountId, null))
            .thenThrow(UnauthenticatedException())

        assertThrows(UnauthenticatedException::class.java) {
            service.submit(request, null)
        }
    }

    @Test
    fun `boundary condition for elapsedMs allows exactly 0 ms and rejects negative`() {
        val attemptId = UUID.randomUUID()
        val requestZero =
            TrainingAttemptRequest(
                attemptId = attemptId,
                puzzleId = "puzzle-1",
                solved = true,
                fen = FEN,
                playerColor = "WHITE",
                mode = "STOPWATCH",
                elapsedMs = 0,
                allowedMs = null,
                outcome = "SUBMITTED",
            )
        val response = service.submit(requestZero, null)
        assertEquals(0L, response.elapsedMs)

        val requestNegative = requestZero.copy(elapsedMs = -1)
        val ex =
            assertThrows(IllegalArgumentException::class.java) {
                service.submit(requestNegative, null)
            }
        assertEquals("Elapsed time cannot be negative: -1ms", ex.message)
    }

    @Test
    fun `allowedMs allows null and non-negative, rejects negative`() {
        val baseRequest =
            TrainingAttemptRequest(
                attemptId = UUID.randomUUID(),
                puzzleId = "puzzle-1",
                solved = true,
                fen = FEN,
                playerColor = "WHITE",
                mode = "COUNTDOWN",
                elapsedMs = 1_000,
                allowedMs = 0,
                outcome = "SUBMITTED",
            )

        val responseZero = service.submit(baseRequest, null)
        assertEquals(0, responseZero.allowedMs)

        val responsePositive = service.submit(baseRequest.copy(attemptId = UUID.randomUUID(), allowedMs = 15_000), null)
        assertEquals(15_000, responsePositive.allowedMs)

        val responseNull = service.submit(baseRequest.copy(attemptId = UUID.randomUUID(), allowedMs = null), null)
        assertEquals(null, responseNull.allowedMs)

        val requestNegativeAllowed = baseRequest.copy(allowedMs = -1)
        val ex =
            assertThrows(IllegalArgumentException::class.java) {
                service.submit(requestNegativeAllowed, null)
            }
        assertEquals("Allowed time cannot be negative: -1ms", ex.message)
    }

    @Test
    fun `rejects invalid mode or outcome string values with descriptive exceptions`() {
        val baseRequest =
            TrainingAttemptRequest(
                attemptId = UUID.randomUUID(),
                puzzleId = "puzzle-1",
                solved = true,
                fen = FEN,
                playerColor = "WHITE",
                mode = "STOPWATCH",
                elapsedMs = 1_000,
                allowedMs = null,
                outcome = "SUBMITTED",
            )

        val invalidModeEx =
            assertThrows(IllegalArgumentException::class.java) {
                service.submit(baseRequest.copy(mode = "SPRINT"), null)
            }
        assertEquals("Invalid timing mode: SPRINT", invalidModeEx.message)
        assertNotNull(invalidModeEx.cause)

        val invalidOutcomeEx =
            assertThrows(IllegalArgumentException::class.java) {
                service.submit(baseRequest.copy(outcome = "GAVE_UP"), null)
            }
        assertEquals("Invalid outcome: GAVE_UP", invalidOutcomeEx.message)
        assertNotNull(invalidOutcomeEx.cause)
    }
}
