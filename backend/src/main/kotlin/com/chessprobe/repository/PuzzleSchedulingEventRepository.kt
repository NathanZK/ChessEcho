package com.chessprobe.repository

import com.chessprobe.domain.PuzzleSchedulingEvent
import com.chessprobe.domain.SchedulingEventType
import org.springframework.data.jpa.repository.JpaRepository
import org.springframework.data.jpa.repository.Modifying
import org.springframework.data.jpa.repository.Query
import org.springframework.data.repository.query.Param
import java.time.Instant
import java.util.UUID

/**
 * Persistence for [PuzzleSchedulingEvent]s: puzzle answers a user submitted and events derived from imported games.
 */
interface PuzzleSchedulingEventRepository : JpaRepository<PuzzleSchedulingEvent, UUID> {
    /**
     * Per-outcome counts of the `SOLVED`/`FAILED` answers user [userId] submitted for one position, account and
     * [playerColor]; game-derived events (those with a source occurrence) are excluded.
     *
     * Outcomes with no submissions are absent from the list rather than reported as zero.
     */
    @Query(
        """
        SELECT e.eventType AS outcome, COUNT(e) AS submissionCount FROM PuzzleSchedulingEvent e
        WHERE e.appUser.id = :userId AND e.chessAccount.id = :accountId
          AND e.position.id = :positionId AND e.playerColor = :playerColor
          AND e.eventType IN (com.chessprobe.domain.SchedulingEventType.SOLVED, com.chessprobe.domain.SchedulingEventType.FAILED)
          AND e.sourceOccurrence IS NULL
        GROUP BY e.eventType
        """,
    )
    fun countSubmittedAnswers(
        userId: UUID,
        accountId: UUID,
        positionId: UUID,
        playerColor: String,
    ): List<PuzzleOutcomeCount>

    /**
     * The submission event user [appUserId] stored under the client-generated [submissionId] (unique per user by
     * schema), or `null`. Used after [insertSubmission] to read back the stored row, whether new or a replay.
     */
    fun findByAppUserIdAndSubmissionId(
        appUserId: UUID,
        submissionId: UUID,
    ): PuzzleSchedulingEvent?

    /**
     * Records a submitted puzzle answer unless a conflicting row already exists.
     *
     * Returns 1 when inserted and 0 on any unique conflict (PostgreSQL `ON CONFLICT DO NOTHING`), notably a replay of
     * the same [submissionId] for [userId]; callers then compare the row from [findByAppUserIdAndSubmissionId] to
     * tell an idempotent replay from a conflicting one. [eventType] must be `SOLVED` or `FAILED` and [submittedMove]
     * non-blank and trimmed, or the schema check constraint fails the statement. Flushes pending changes first; the
     * persistence context is not cleared.
     */
    @Modifying(flushAutomatically = true)
    @Query(
        value = """
        INSERT INTO puzzle_scheduling_event
            (id, app_user_id, chess_account_id, position_id, player_color, event_type, occurred_at, submission_id, submitted_move)
        VALUES (:id, :userId, :accountId, :positionId, :playerColor, :eventType, :occurredAt, :submissionId, :submittedMove)
        ON CONFLICT DO NOTHING
        """,
        nativeQuery = true,
    )
    fun insertSubmission(
        id: UUID,
        userId: UUID,
        accountId: UUID,
        positionId: UUID,
        playerColor: String,
        eventType: String,
        occurredAt: Instant,
        submissionId: UUID,
        submittedMove: String,
    ): Int

    /**
     * Personal read (#457): training history belongs to one `(AppUser, ChessAccount)` pair, never
     * to the shared account alone. `appUserId = null` selects guest history.
     */
    @Query(
        """
        SELECT e FROM PuzzleSchedulingEvent e
        WHERE e.chessAccount.id = :accountId
          AND ((:appUserId IS NULL AND e.appUser IS NULL) OR e.appUser.id = :appUserId)
          AND e.position.id IN :positionIds
          AND (:playerColor = 'BOTH' OR e.playerColor = :playerColor)
        ORDER BY e.occurredAt ASC, e.id ASC
        """,
    )
    fun findHistory(
        @Param("appUserId") appUserId: UUID?,
        @Param("accountId") accountId: UUID,
        @Param("positionIds") positionIds: Collection<UUID>,
        @Param("playerColor") playerColor: String,
    ): List<PuzzleSchedulingEvent>

    /** Every puzzle user [appUserId] has solved for account [accountId], oldest first. */
    @Query(
        """
        SELECT new com.chessprobe.repository.SolvedPuzzle(e.id, e.position.id, e.playerColor, e.occurredAt)
        FROM PuzzleSchedulingEvent e
        WHERE e.appUser.id = :appUserId AND e.chessAccount.id = :accountId
          AND e.eventType = com.chessprobe.domain.SchedulingEventType.SOLVED
        ORDER BY e.occurredAt ASC, e.id ASC
        """,
    )
    fun findSolved(
        @Param("appUserId") appUserId: UUID,
        @Param("accountId") accountId: UUID,
    ): List<SolvedPuzzle>

    /**
     * Import-replay conflict recovery (#457). The matching key mirrors the `uk_puzzle_event_source_type`
     * unique index, including its `NULLS NOT DISTINCT` semantics: the `appUserId` predicate must be
     * null-safe, because a plain equality never matches a guest row and would leave a recoverable
     * conflict unrecovered.
     */
    @Query(
        "SELECT e FROM PuzzleSchedulingEvent e " +
            "WHERE ((:appUserId IS NULL AND e.appUser IS NULL) OR e.appUser.id = :appUserId) " +
            "AND e.sourceOccurrence.id = :sourceOccurrenceId AND e.eventType = :eventType",
    )
    fun findExistingClaim(
        @Param("appUserId") appUserId: UUID?,
        @Param("sourceOccurrenceId") sourceOccurrenceId: UUID,
        @Param("eventType") eventType: SchedulingEventType,
    ): PuzzleSchedulingEvent?
}

/** Count of puzzle submissions with one outcome, projected by `countSubmittedAnswers`. */
interface PuzzleOutcomeCount {
    val outcome: SchedulingEventType
    val submissionCount: Long
}

/** One `SOLVED` event, projected by `findSolved`. */
data class SolvedPuzzle(
    val id: UUID,
    val positionId: UUID,
    val playerColor: String,
    val occurredAt: Instant,
)
