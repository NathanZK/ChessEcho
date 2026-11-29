package com.chessprobe.dto

import java.time.Instant
import java.util.UUID

/**
 * Body of `POST /api/puzzles/attempt`.
 *
 * [mode] and [outcome] must name [com.chessprobe.domain.TrainingAttemptMode] and
 * [com.chessprobe.domain.TrainingAttemptOutcome] entries; an unknown name or a negative duration is rejected with
 * 400. [elapsedMs] is the time spent and [allowedMs] the countdown allowance (`null` when none was set), both in
 * milliseconds. [accountId] is the account to attribute the attempt to; it is required for a signed-in user.
 */
data class TrainingAttemptRequest(
    val attemptId: UUID,
    val puzzleId: String,
    val mode: String,
    val elapsedMs: Long,
    val allowedMs: Long? = null,
    val outcome: String,
    val accountId: UUID? = null,
)

/** The stored training attempt; [recordedAt] is the server time it was saved. */
data class TrainingAttemptResponse(
    val attemptId: UUID,
    val puzzleId: String,
    val mode: String,
    val elapsedMs: Long,
    val allowedMs: Long? = null,
    val outcome: String,
    val recordedAt: Instant,
)
