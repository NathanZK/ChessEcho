package com.chessprobe.service

import com.chessprobe.domain.PositionOccurrence
import com.chessprobe.domain.PuzzleSchedulingEvent
import com.chessprobe.domain.SchedulingEventType
import com.chessprobe.domain.TrainingAttemptOutcome
import com.chessprobe.dto.PuzzleAttemptCountResponse
import com.chessprobe.dto.PuzzleEventRequest
import com.chessprobe.dto.PuzzleSubmissionReceipt
import com.chessprobe.repository.AppUserRepository
import com.chessprobe.repository.PositionOccurrenceRepository
import com.chessprobe.repository.PuzzleSchedulingEventRepository
import com.chessprobe.repository.TrainingAttemptRepository
import com.chessprobe.service.auth.AuthenticatedPrincipal
import com.chessprobe.service.similarity.FenPositionValidator
import org.springframework.stereotype.Service
import org.springframework.transaction.annotation.Isolation
import org.springframework.transaction.annotation.Transactional
import java.time.Instant
import java.util.UUID

/** Persists a signed-in user's puzzle answers and scheduling events, and counts their recorded attempts. */
@Service
class PuzzleSubmissionService(
    private val accounts: AccountOwnershipService,
    private val occurrences: PositionOccurrenceRepository,
    private val events: PuzzleSchedulingEventRepository,
    private val appUsers: AppUserRepository,
    private val attempts: TrainingAttemptRepository,
    private val fenValidator: FenPositionValidator,
) {
    /**
     * Idempotently stores a SOLVED/FAILED answer keyed by the principal and `submissionId`.
     *
     * Retrying with the same `submissionId` and identical answer returns the same receipt without a second row,
     * including under concurrent requests (insert is `ON CONFLICT DO NOTHING`, then the stored row is re-read).
     *
     * @throws IllegalArgumentException when `submissionId` or `submittedMove` is missing, the move is blank,
     *   untrimmed or over 255 chars, the event type is not SOLVED/FAILED, or the colour is not WHITE/BLACK.
     * @throws AccountSelectionRequiredException when no account is selected.
     * @throws NoSuchElementException when the position does not occur in the account's games for that colour.
     * @throws PuzzleSubmissionConflictException when the `submissionId` was already used for a different answer.
     */
    @Transactional(isolation = Isolation.READ_COMMITTED)
    fun record(
        request: PuzzleEventRequest,
        principal: AuthenticatedPrincipal,
    ): PuzzleSubmissionReceipt {
        val submissionId = requireNotNull(request.submissionId) { "submissionId is required" }
        val move = requireNotNull(request.submittedMove) { "submittedMove is required" }
        require(move.isNotBlank() && move == move.trim() && move.length <= 255) { "submittedMove must be nonblank canonical SAN" }
        require(request.eventType == SchedulingEventType.SOLVED || request.eventType == SchedulingEventType.FAILED) {
            "Identified submissions must be SOLVED or FAILED"
        }
        val accountId = request.accountId ?: throw AccountSelectionRequiredException()
        validateContext(accountId, request.positionId, request.playerColor, principal)
        events.insertSubmission(
            UUID.randomUUID(),
            principal.appUserId,
            accountId,
            request.positionId,
            request.playerColor,
            request.eventType.name,
            Instant.now(),
            submissionId,
            move,
        )
        // Separate READ COMMITTED statement sees the winner after a concurrent insert waits.
        val stored =
            events.findByAppUserIdAndSubmissionId(principal.appUserId, submissionId)
                ?: throw IllegalStateException("Persisted puzzle submission receipt is missing")
        if (!isMatchingSubmission(stored, accountId, request, move)) {
            throw PuzzleSubmissionConflictException()
        }
        return PuzzleSubmissionReceipt(submissionId)
    }

    /**
     * Records a non-submission scheduling event for the principal on the selected shared account.
     * Returns false when the account has no occurrence of the position (nothing is saved).
     */
    fun recordSchedulingEvent(
        request: PuzzleEventRequest,
        principal: AuthenticatedPrincipal,
    ): Boolean {
        val accountId = request.accountId ?: throw AccountSelectionRequiredException()
        val account = accounts.resolveSharedAccount(accountId, principal)
        val occurrence =
            occurrences
                .findByChessAccountIdAndPlayerColorAndPositionIdIn(
                    account.id,
                    request.playerColor,
                    listOf(request.positionId),
                ).firstOrNull()
                ?: return false
        events.save(
            PuzzleSchedulingEvent(
                appUser = appUsers.getReferenceById(principal.appUserId),
                chessAccount = occurrence.chessAccount,
                position = occurrence.position,
                playerColor = request.playerColor,
                eventType = request.eventType,
                occurredAt = Instant.now(),
            ),
        )
        return true
    }

    private fun isMatchingSubmission(
        stored: PuzzleSchedulingEvent,
        accountId: UUID,
        request: PuzzleEventRequest,
        move: String,
    ): Boolean =
        stored.chessAccount.id == accountId &&
            stored.position.id == request.positionId &&
            stored.playerColor == request.playerColor &&
            stored.eventType == request.eventType &&
            stored.submittedMove == move

    /**
     * Counts the principal's attempts at the position as [playerColor], on any account; [accountId] only has to have
     * reached it.
     *
     * @throws IllegalArgumentException when [playerColor] is not `WHITE` or `BLACK`.
     * @throws NoSuchElementException when the position does not occur in the account's games for that colour.
     */
    @Transactional(readOnly = true)
    fun count(
        accountId: UUID,
        positionId: UUID,
        playerColor: String,
        principal: AuthenticatedPrincipal,
    ): PuzzleAttemptCountResponse {
        val occurrence = validateContext(accountId, positionId, playerColor, principal)
        return attemptCounts(principal, occurrence.position.hash, playerColor)
    }

    /**
     * Counts the principal's attempts at any position given as [fen], including one that occurs in no game.
     *
     * @throws IllegalArgumentException when [fen] is not a valid position or [playerColor] is not `WHITE` or `BLACK`.
     */
    @Transactional(readOnly = true)
    fun countByFen(
        fen: String,
        playerColor: String,
        principal: AuthenticatedPrincipal,
    ): PuzzleAttemptCountResponse {
        requireColor(playerColor)
        return attemptCounts(principal, fenValidator.positionHash(fen), playerColor)
    }

    // One read, so the four numbers cannot disagree while attempts are being recorded.
    // shortcut: loads every attempt of one user at one position; aggregate in SQL if that grows past hundreds.
    private fun attemptCounts(
        principal: AuthenticatedPrincipal,
        positionHash: String,
        playerColor: String,
    ): PuzzleAttemptCountResponse {
        val recorded =
            attempts.findByAppUserIdAndPositionHashAndPlayerColorOrderByCreatedAtAsc(principal.appUserId, positionHash, playerColor)
        val solved = recorded.filter { it.solved }
        val times = solved.mapNotNull { it.elapsedMs }
        return PuzzleAttemptCountResponse(
            solvedCount = solved.size.toLong(),
            failedCount = recorded.count { !it.solved && it.outcome != TrainingAttemptOutcome.CANCELLED }.toLong(),
            bestSolvedMs = times.minOrNull(),
            lastSolvedMs = times.lastOrNull(),
        )
    }

    private fun requireColor(playerColor: String) {
        require(playerColor == "WHITE" || playerColor == "BLACK") { "playerColor must be WHITE or BLACK" }
    }

    private fun validateContext(
        accountId: UUID,
        positionId: UUID,
        playerColor: String,
        principal: AuthenticatedPrincipal,
    ): PositionOccurrence {
        requireColor(playerColor)
        accounts.resolveSharedAccount(accountId, principal)
        return occurrences.findByChessAccountIdAndPlayerColorAndPositionIdIn(accountId, playerColor, listOf(positionId)).firstOrNull()
            ?: throw NoSuchElementException("Puzzle position is not present in the selected account/color")
    }
}

/** A `submissionId` was reused for a different answer; mapped to HTTP 409 `PUZZLE_SUBMISSION_CONFLICT`. */
class PuzzleSubmissionConflictException : RuntimeException("Submission identity was already used for a different answer")
