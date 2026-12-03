package com.chessprobe.dto

import com.chessprobe.domain.SchedulingEventType
import java.util.UUID

/**
 * Body of `POST /api/puzzles/events`.
 *
 * With [submissionId] and [submittedMove] (both or neither), it is an idempotent `SOLVED`/`FAILED` puzzle submission
 * answered with a [PuzzleSubmissionReceipt]; replaying a submission id with different content is a conflict.
 * Without them it records a plain scheduling event, answered with 404 when the account never reached the position.
 */
data class PuzzleEventRequest(
    val positionId: UUID,
    val playerColor: String,
    val eventType: SchedulingEventType,
    val accountId: UUID? = null,
    val submissionId: UUID? = null,
    val submittedMove: String? = null,
)

/** Acknowledges a stored puzzle submission; [submissionId] echoes the client-chosen id. */
data class PuzzleSubmissionReceipt(
    val submissionId: UUID,
)

/**
 * Body of both attempt-count reads: the user's solved and failed attempts at one position and colour, with the
 * fastest and the most recent solve time in milliseconds (`null` when no solve was timed).
 */
data class PuzzleAttemptCountResponse(
    val solvedCount: Long,
    val failedCount: Long,
    val bestSolvedMs: Long?,
    val lastSolvedMs: Long?,
)
