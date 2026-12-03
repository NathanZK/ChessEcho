package com.chessprobe.service

import com.chessprobe.domain.TrainingAttemptMode
import com.chessprobe.domain.TrainingAttemptOutcome
import com.chessprobe.dto.TrainingAttemptRequest
import com.chessprobe.dto.TrainingAttemptResponse
import com.chessprobe.repository.PositionRepository
import com.chessprobe.repository.TrainingAttemptRepository
import com.chessprobe.service.auth.AuthenticatedPrincipal
import com.chessprobe.service.similarity.FenPositionValidator
import org.springframework.stereotype.Service
import org.springframework.transaction.annotation.Isolation
import org.springframework.transaction.annotation.Transactional
import java.time.Instant

/** Records training attempts for signed-in users and anonymous guests. */
@Service
@Transactional(isolation = Isolation.READ_COMMITTED)
class TrainingAttemptService(
    private val trainingAttemptRepository: TrainingAttemptRepository,
    private val accountOwnershipService: AccountOwnershipService,
    private val positionRepository: PositionRepository,
    private val fenValidator: FenPositionValidator,
) {
    /** Same as [submitAttempt] with the arguments in controller order. */
    fun submit(
        request: TrainingAttemptRequest,
        principal: AuthenticatedPrincipal?,
    ): TrainingAttemptResponse = submitAttempt(principal, request)

    /**
     * Validates and saves one attempt under the client-supplied attempt id, returning what was stored.
     *
     * A signed-in [principal] must select an account (any account is accepted, shared access), except for a
     * typed-in `fen`, which belongs to no account and is counted per user whether or not one is named; a guest
     * (`principal == null`) records an attempt without account or user. Durations are milliseconds; an elapsed time
     * over [MAX_ELAPSED_MS] is stored as that. The attempt is stored as solved only when the request says so, the
     * outcome is `SUBMITTED` and no hint was used. No scheduling event is written.
     *
     * @throws AccountSelectionRequiredException when a signed-in principal sends neither an account id nor a `fen`.
     * @throws UnauthenticatedException when a guest sends an account id.
     * @throws AccountNotFoundException when the selected account does not exist.
     * @throws IllegalArgumentException when `elapsedMs` or `allowedMs` is negative, `mode`/`outcome` is not a
     *   [TrainingAttemptMode]/[TrainingAttemptOutcome] name, `solved` is missing, or the position is not given as
     *   exactly one of `positionId` or a valid `fen` with `playerColor`.
     * @throws NoSuchElementException when `positionId` is unknown.
     */
    fun submitAttempt(
        principal: AuthenticatedPrincipal?,
        request: TrainingAttemptRequest,
    ): TrainingAttemptResponse {
        val chessAccount =
            when {
                request.accountId != null -> accountOwnershipService.resolveSharedAccount(request.accountId, principal)
                principal != null && request.fen == null -> throw AccountSelectionRequiredException()
                else -> null
            }

        requireNonNegativeDurations(request)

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

        val solved = requireNotNull(request.solved) { "solved is required" }
        val (positionHash, playerColor) = identify(request)

        // Insert-only: an existing attemptId is never rewritten, so the stored row alone decides ownership (#862).
        trainingAttemptRepository.insertIfAbsent(
            id = request.attemptId,
            puzzleId = request.puzzleId,
            positionHash = positionHash,
            playerColor = playerColor,
            solved = solved && outcome == TrainingAttemptOutcome.SUBMITTED && !request.hintUsed,
            hintUsed = request.hintUsed,
            mode = mode.name,
            elapsedMs = request.elapsedMs?.coerceAtMost(MAX_ELAPSED_MS),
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
            solved = saved.solved,
            hintUsed = saved.hintUsed,
        )
    }

    private fun requireNonNegativeDurations(request: TrainingAttemptRequest) {
        require(request.elapsedMs == null || request.elapsedMs >= 0) { "Elapsed time cannot be negative: ${request.elapsedMs}ms" }
        require(request.allowedMs == null || request.allowedMs >= 0) { "Allowed time cannot be negative: ${request.allowedMs}ms" }
    }

    /** The request's position as (hash, player colour). */
    private fun identify(request: TrainingAttemptRequest): Pair<String, String> {
        require((request.positionId == null) != (request.fen == null)) {
            "Provide exactly one of positionId or fen with playerColor"
        }
        if (request.positionId != null) {
            val position =
                positionRepository
                    .findById(request.positionId)
                    .orElseThrow { NoSuchElementException("Position not found: ${request.positionId}") }
            // Imports record only the user's own turns, so the side to move is the player's colour.
            val sideToMove = if (position.fen.split(" ").getOrNull(1) == "b") "BLACK" else "WHITE"
            require(request.playerColor == null || request.playerColor == sideToMove) {
                "playerColor does not match the position"
            }
            return position.hash to sideToMove
        }
        val color = requireNotNull(request.playerColor) { "playerColor is required with fen" }
        require(color == "WHITE" || color == "BLACK") { "playerColor must be WHITE or BLACK" }
        return fenValidator.positionHash(requireNotNull(request.fen)) to color
    }

    /** Limits applied to what a client reports. */
    companion object {
        /** Longest elapsed time stored; a tab left open longer is recorded as this (one hour). */
        const val MAX_ELAPSED_MS = 3_600_000L
    }
}
