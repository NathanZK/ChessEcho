package com.chessprobe.service

import com.chessprobe.domain.TrainingAttemptMode
import com.chessprobe.domain.TrainingAttemptOutcome
import com.chessprobe.dto.TrainingAttemptRequest
import com.chessprobe.dto.TrainingAttemptResponse
import com.chessprobe.repository.TrainingAttemptRepository
import com.chessprobe.service.auth.AuthenticatedPrincipal
import org.springframework.stereotype.Service
import org.springframework.transaction.annotation.Isolation
import org.springframework.transaction.annotation.Transactional
import java.time.Instant

/** Records timed training-puzzle attempts for signed-in users and anonymous guests. */
@Service
@Transactional(isolation = Isolation.READ_COMMITTED)
class TrainingAttemptService(
    private val trainingAttemptRepository: TrainingAttemptRepository,
    private val accountOwnershipService: AccountOwnershipService,
) {
    /** Same as [submitAttempt] with the arguments in controller order. */
    fun submit(
        request: TrainingAttemptRequest,
        principal: AuthenticatedPrincipal?,
    ): TrainingAttemptResponse = submitAttempt(principal, request)

    /**
     * Validates and saves one attempt under the client-supplied attempt id, returning what was stored.
     *
     * A signed-in [principal] must select an account (any account is accepted, shared access); a guest
     * (`principal == null`) records an attempt without account or user. Durations are milliseconds.
     *
     * @throws AccountSelectionRequiredException when a signed-in principal sends no account id.
     * @throws UnauthenticatedException when a guest sends an account id.
     * @throws AccountNotFoundException when the selected account does not exist.
     * @throws IllegalArgumentException when `elapsedMs` or `allowedMs` is negative, or `mode`/`outcome` is not a
     *   [TrainingAttemptMode]/[TrainingAttemptOutcome] name.
     */
    fun submitAttempt(
        principal: AuthenticatedPrincipal?,
        request: TrainingAttemptRequest,
    ): TrainingAttemptResponse {
        val chessAccount =
            when {
                request.accountId != null -> accountOwnershipService.resolveSharedAccount(request.accountId, principal)
                principal != null -> throw AccountSelectionRequiredException()
                else -> null
            }

        // Validate non-negative durations
        if (request.elapsedMs < 0) {
            throw IllegalArgumentException("Elapsed time cannot be negative: ${request.elapsedMs}ms")
        }
        if (request.allowedMs != null && request.allowedMs < 0) {
            throw IllegalArgumentException(
                "Allowed time cannot be negative: ${request.allowedMs}ms",
            )
        }

        // Parse timing mode and outcome enums
        val mode =
            try {
                TrainingAttemptMode.valueOf(request.mode)
            } catch (e: IllegalArgumentException) {
                throw IllegalArgumentException("Invalid timing mode: ${request.mode}", e)
            }

        val outcome =
            try {
                TrainingAttemptOutcome.valueOf(request.outcome)
            } catch (e: IllegalArgumentException) {
                throw IllegalArgumentException("Invalid outcome: ${request.outcome}", e)
            }

        // Insert-only: an existing attemptId is never rewritten, so the stored row alone decides ownership (#862).
        trainingAttemptRepository.insertIfAbsent(
            id = request.attemptId,
            puzzleId = request.puzzleId,
            mode = mode.name,
            elapsedMs = request.elapsedMs,
            allowedMs = request.allowedMs,
            outcome = outcome.name,
            chessAccountId = chessAccount?.id,
            appUserId = principal?.appUserId,
            createdAt = Instant.now(),
        )
        // Separate READ COMMITTED statement sees the winner after a concurrent insert waits.
        val saved =
            trainingAttemptRepository
                .findById(request.attemptId)
                .orElseThrow { IllegalStateException("Persisted training attempt is missing") }
        if (saved.appUser?.id != principal?.appUserId || saved.chessAccount?.id != chessAccount?.id) {
            throw PuzzleSubmissionConflictException()
        }

        return TrainingAttemptResponse(
            attemptId = saved.id,
            puzzleId = saved.puzzleId,
            mode = saved.mode.name,
            elapsedMs = saved.elapsedMs,
            allowedMs = saved.allowedMs,
            outcome = saved.outcome.name,
            recordedAt = saved.createdAt,
        )
    }
}
