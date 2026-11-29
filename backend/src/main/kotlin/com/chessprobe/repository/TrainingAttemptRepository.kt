package com.chessprobe.repository

import com.chessprobe.domain.TrainingAttempt
import org.springframework.data.jpa.repository.JpaRepository
import org.springframework.data.jpa.repository.Modifying
import org.springframework.data.jpa.repository.Query
import org.springframework.stereotype.Repository
import java.time.Instant
import java.util.UUID

/**
 * Store of timed training-puzzle attempts, written once per attempt by `TrainingAttemptService` and never updated.
 *
 * Attempts are keyed by the client-supplied puzzle id string, which is not a foreign key; the account and user
 * links are optional (anonymous attempts).
 */
@Repository
interface TrainingAttemptRepository : JpaRepository<TrainingAttempt, UUID> {
    /** Every recorded attempt at [puzzleId], across all users and accounts, in no defined order. */
    fun findByPuzzleId(puzzleId: String): List<TrainingAttempt>

    /** Attempt [id] only if it belongs to [puzzleId]; `null` when absent or recorded for another puzzle. */
    fun findByIdAndPuzzleId(
        id: UUID,
        puzzleId: String,
    ): TrainingAttempt?

    /** Insert-only (#862): an existing attempt id is never updated; the caller re-reads the winning row. */
    @Modifying(flushAutomatically = true)
    @Query(
        value = """
        INSERT INTO training_attempt
            (id, puzzle_id, mode, elapsed_ms, allowed_ms, outcome, chess_account_id, app_user_id, created_at)
        VALUES (:id, :puzzleId, :mode, :elapsedMs, CAST(:allowedMs AS BIGINT), :outcome,
            CAST(:chessAccountId AS UUID), CAST(:appUserId AS UUID), :createdAt)
        ON CONFLICT (id) DO NOTHING
        """,
        nativeQuery = true,
    )
    fun insertIfAbsent(
        id: UUID,
        puzzleId: String,
        mode: String,
        elapsedMs: Long,
        allowedMs: Long?,
        outcome: String,
        chessAccountId: UUID?,
        appUserId: UUID?,
        createdAt: Instant,
    ): Int
}
