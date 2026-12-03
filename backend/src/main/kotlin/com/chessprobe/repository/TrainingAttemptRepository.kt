package com.chessprobe.repository

import com.chessprobe.domain.TrainingAttempt
import org.springframework.data.jpa.repository.JpaRepository
import org.springframework.data.jpa.repository.Modifying
import org.springframework.data.jpa.repository.Query
import org.springframework.stereotype.Repository
import java.time.Instant
import java.util.UUID

/**
 * Store of training attempts, written once per attempt by `TrainingAttemptService` and never updated.
 *
 * Each names its position by hash, which need not match a `position` row, and keeps the client-supplied puzzle id
 * string; the account and user links are optional (anonymous attempts).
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

    /** User [appUserId]'s attempts at one position as [playerColor], on any account, oldest first. */
    fun findByAppUserIdAndPositionHashAndPlayerColorOrderByCreatedAtAsc(
        appUserId: UUID,
        positionHash: String,
        playerColor: String,
    ): List<TrainingAttempt>

    /** Insert-only (#862): an existing attempt id is never updated; the caller re-reads the winning row. */
    @Modifying(flushAutomatically = true)
    @Query(
        value = """
        INSERT INTO training_attempt
            (id, puzzle_id, position_hash, player_color, solved, hint_used, mode, elapsed_ms, allowed_ms, outcome,
             chess_account_id, app_user_id, created_at)
        VALUES (:id, :puzzleId, :positionHash, :playerColor, :solved, :hintUsed, :mode, CAST(:elapsedMs AS BIGINT),
            CAST(:allowedMs AS BIGINT), :outcome, CAST(:chessAccountId AS UUID), CAST(:appUserId AS UUID), :createdAt)
        ON CONFLICT (id) DO NOTHING
        """,
        nativeQuery = true,
    )
    fun insertIfAbsent(
        id: UUID,
        puzzleId: String,
        positionHash: String,
        playerColor: String,
        solved: Boolean,
        hintUsed: Boolean,
        mode: String,
        elapsedMs: Long?,
        allowedMs: Long?,
        outcome: String,
        chessAccountId: UUID?,
        appUserId: UUID?,
        createdAt: Instant,
    ): Int
}
