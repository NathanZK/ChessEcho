package com.chessprobe.repository

import com.chessprobe.domain.AsyncJob
import jakarta.persistence.LockModeType
import org.springframework.data.jpa.repository.JpaRepository
import org.springframework.data.jpa.repository.Lock
import org.springframework.data.jpa.repository.Modifying
import org.springframework.data.jpa.repository.Query
import org.springframework.data.repository.query.Param
import java.time.Instant
import java.util.UUID

/**
 * Persistence for import [AsyncJob]s.
 *
 * Statuses are the job's string status values (`QUEUED`, `PROCESSING`, ...). The `ForUpdate` lookups take
 * pessimistic write locks and must run inside a transaction.
 */
interface AsyncJobRepository : JpaRepository<AsyncJob, UUID> {
    /**
     * The job for [username] (exact, case-sensitive match) whose status is in [statuses], or `null`.
     *
     * Throws `IncorrectResultSizeDataAccessException` if more than one job matches; the database only guarantees
     * one active job per chess account, not per username.
     */
    fun findByUsernameAndStatusIn(
        username: String,
        statuses: List<String>,
    ): AsyncJob?

    /**
     * The job of account [chessAccountId] whose status is in [statuses], or `null`.
     *
     * Unique when [statuses] are the active ones (`QUEUED`, `PROCESSING`), which the schema limits to one per
     * account; with other statuses more than one match throws `IncorrectResultSizeDataAccessException`.
     */
    fun findByChessAccountIdAndStatusIn(
        chessAccountId: UUID,
        statuses: List<String>,
    ): AsyncJob?

    /**
     * Job [id] with its chess account fetched eagerly, unlocked.
     *
     * Returns `null` both when the job is absent and when it has no chess account (inner fetch join).
     */
    @Query(
        "SELECT j FROM AsyncJob j JOIN FETCH j.chessAccount " +
            "WHERE j.id = :id",
    )
    fun findByIdWithAccount(
        @Param("id") id: UUID,
    ): AsyncJob?

    /**
     * Job [id] with its chess account fetched, under a pessimistic write lock.
     *
     * Returns `null` both when the job is absent and when it has no chess account; use [findAnyByIdForUpdate] to
     * lock a job regardless of its account.
     */
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query(
        "SELECT j FROM AsyncJob j JOIN FETCH j.chessAccount WHERE j.id = :id",
    )
    fun findByIdForUpdate(
        @Param("id") id: UUID,
    ): AsyncJob?

    /**
     * Ids of PROCESSING jobs whose worker lease has lapsed, i.e. jobs left behind
     * by a crashed or killed worker. Selected without a lock so the recovery sweep
     * can lock each candidate individually and re-verify staleness.
     */
    @Query(
        "SELECT j.id FROM AsyncJob j " +
            "WHERE j.status = 'PROCESSING' AND (j.leaseExpiresAt IS NULL OR j.leaseExpiresAt < :now)",
    )
    fun findStaleProcessingJobIds(
        @Param("now") now: Instant,
    ): List<UUID>

    /**
     * Ids of QUEUED jobs created before [createdBefore]: jobs whose @Async task was lost (restart or crash
     * between creation and task start). Re-submitting is safe because claiming a job is idempotent.
     */
    @Query("SELECT j.id FROM AsyncJob j WHERE j.status = 'QUEUED' AND j.createdAt < :createdBefore")
    fun findStaleQueuedJobIds(
        @Param("createdBefore") createdBefore: Instant,
    ): List<UUID>

    /** Job [id] under a pessimistic write lock, with or without a chess account, or `null` if absent. */
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("SELECT j FROM AsyncJob j WHERE j.id = :id")
    fun findAnyByIdForUpdate(
        @Param("id") id: UUID,
    ): AsyncJob?

    /**
     * Heartbeat for a running analysis: refreshes the claim only while [token] still owns it.
     * Returns 0 when the claim was lost (finished or reclaimed by another trigger).
     */
    @Modifying
    @Query(
        "UPDATE AsyncJob j SET j.updatedAt = :now " +
            "WHERE j.id = :id AND j.workerToken = :token AND j.analysisStatus = 'ANALYZING'",
    )
    fun renewAnalysisClaim(
        @Param("id") id: UUID,
        @Param("token") token: UUID,
        @Param("now") now: Instant,
    ): Int
}
