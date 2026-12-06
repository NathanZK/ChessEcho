package com.chessprobe.repository.clustering

import com.chessprobe.domain.clustering.ClusterType
import com.chessprobe.domain.clustering.PositionCluster
import com.chessprobe.domain.clustering.PositionClusterAssignment
import com.chessprobe.domain.clustering.PositionClusterAssignmentId
import com.chessprobe.domain.clustering.PositionClusterAssignmentStatus
import com.chessprobe.domain.clustering.PositionClusterSnapshot
import com.chessprobe.domain.clustering.PositionClusterSnapshotStatus
import com.chessprobe.domain.clustering.PositionContinuationArtifact
import com.chessprobe.domain.clustering.PositionContinuationStatus
import com.chessprobe.domain.clustering.TacticalResolutionStatus
import com.chessprobe.domain.continuation.TerminationReason
import com.chessprobe.repository.ANALYZED_GAME_IDS
import org.springframework.data.jpa.repository.JpaRepository
import org.springframework.data.jpa.repository.Modifying
import org.springframework.data.jpa.repository.Query
import org.springframework.data.repository.query.Param
import java.time.Instant
import java.util.UUID

/** What a search needs to know about one stored continuation; see `findState`. */
interface ContinuationState {
    /** The artifact's id. */
    val id: UUID

    /** Whether the continuation is pending, completed or failed. */
    val status: PositionContinuationStatus

    /** How the forcing line ended; `null` until one has been computed. */
    val resolutionStatus: TacticalResolutionStatus?

    /** The resolved line as space-separated UCI moves; `null` until computed. */
    val resolvedMoves: String?

    /** Depth (plies) of the nominal search; `null` until computed. */
    val achievedDepth: Int?

    /** When the current worker's lease ends; `null` when no one holds it. */
    val leaseExpiresAt: Instant?
}

/**
 * Persistence for [PositionClusterSnapshot]s, versioned per (account, [ClusterType]); the schema allows at most one
 * ACTIVE snapshot per pair.
 */
interface PositionClusterSnapshotRepository : JpaRepository<PositionClusterSnapshot, UUID> {
    /**
     * The snapshot of account [accountId] and [clusterType] in [status], or `null` if none.
     *
     * Unique for ACTIVE; for a status several versions can share, more than one match throws
     * `IncorrectResultSizeDataAccessException`.
     */
    fun findByAccountIdAndClusterTypeAndStatus(
        accountId: UUID,
        clusterType: ClusterType,
        status: PositionClusterSnapshotStatus,
    ): PositionClusterSnapshot?

    /** Account [accountId]'s snapshots of every cluster type in [status], read in one statement. */
    fun findAllByAccountIdAndStatus(
        accountId: UUID,
        status: PositionClusterSnapshotStatus,
    ): List<PositionClusterSnapshot>

    /**
     * Records on snapshot [snapshotId] the account's currently analysed games (see
     * `GameRepository.findAnalyzedGameIds`) in one statement; returns how many. Flushes first, so the snapshot row
     * exists.
     */
    @Modifying(flushAutomatically = true)
    @Query(
        value =
            "INSERT INTO position_cluster_snapshot_game (snapshot_id, game_id) " +
                "SELECT CAST(:snapshotId AS uuid), analyzed.id FROM (" + ANALYZED_GAME_IDS + ") analyzed",
        nativeQuery = true,
    )
    fun recordAnalyzedGames(
        @Param("snapshotId") snapshotId: UUID,
        @Param("chessAccountId") chessAccountId: UUID,
        @Param("minOccurrences") minOccurrences: Long,
    ): Int

    /** [findByAccountIdAndClusterTypeAndStatus] for [ClusterType.STRUCTURAL] snapshots. */
    fun findByAccountIdAndStatus(
        accountId: UUID,
        status: PositionClusterSnapshotStatus,
    ): PositionClusterSnapshot? = findByAccountIdAndClusterTypeAndStatus(accountId, ClusterType.STRUCTURAL, status)

    /** Highest snapshot version of account [accountId] and [clusterType] in any status, or 0 when none exist. */
    @Query(
        "SELECT COALESCE(MAX(s.snapshotVersion), 0) FROM PositionClusterSnapshot s " +
            "WHERE s.accountId = :accountId AND s.clusterType = :clusterType",
    )
    fun findMaxVersionByAccountIdAndClusterType(
        @Param("accountId") accountId: UUID,
        @Param("clusterType") clusterType: ClusterType,
    ): Int

    /** Every snapshot of account [accountId] and [clusterType], in any status, newest version first. */
    fun findByAccountIdAndClusterTypeOrderBySnapshotVersionDesc(
        accountId: UUID,
        clusterType: ClusterType,
    ): List<PositionClusterSnapshot>

    /**
     * Moves every snapshot of account [accountId] and [clusterType] that is in [oldStatus] and older than
     * [currentVersion] to [newStatus]; returns the number changed. Used to supersede the previous ACTIVE snapshot
     * before promoting a new one.
     *
     * Bulk JPQL update without flush or clear: it bypasses the persistence context, so snapshot entities already
     * loaded in the transaction keep their old status.
     */
    @Modifying
    @Query(
        "UPDATE PositionClusterSnapshot s SET s.status = :newStatus " +
            "WHERE s.accountId = :accountId AND s.clusterType = :clusterType AND s.status = :oldStatus " +
            "AND s.snapshotVersion < :currentVersion",
    )
    fun updateStatusForAccountAndClusterType(
        @Param("accountId") accountId: UUID,
        @Param("clusterType") clusterType: ClusterType,
        @Param("oldStatus") oldStatus: PositionClusterSnapshotStatus,
        @Param("newStatus") newStatus: PositionClusterSnapshotStatus,
        @Param("currentVersion") currentVersion: Int,
    ): Int
}

/**
 * Clusters of a [PositionClusterSnapshot], unique per (snapshot, cluster index); saved by `PositionClusteringService`
 * while it generates the snapshot and read back by snapshot or by id.
 */
interface PositionClusterRepository : JpaRepository<PositionCluster, UUID> {
    /** Clusters of snapshot [snapshotId] in ascending cluster-index order; empty for an unknown or empty snapshot. */
    fun findBySnapshotIdOrderByClusterIndexAsc(snapshotId: UUID): List<PositionCluster>

    /** Clusters of every snapshot in [snapshotIds], in no defined order. */
    fun findBySnapshotIdIn(snapshotIds: Collection<UUID>): List<PositionCluster>
}

/** Persistence for [PositionClusterAssignment]s: one clustering outcome per position per snapshot. */
interface PositionClusterAssignmentRepository : JpaRepository<PositionClusterAssignment, PositionClusterAssignmentId> {
    /** Every position's assignment in snapshot [snapshotId], whatever its status, in no defined order. */
    fun findByIdSnapshotId(snapshotId: UUID): List<PositionClusterAssignment>

    /** Members of cluster [clusterId], in no defined order; only ASSIGNED rows match, since others have no cluster. */
    fun findByClusterId(clusterId: UUID): List<PositionClusterAssignment>

    /** The clustered (ASSIGNED) members of every snapshot in [snapshotIds], in no defined order. */
    @Query("SELECT a FROM PositionClusterAssignment a WHERE a.id.snapshotId IN :snapshotIds AND a.clusterId IS NOT NULL")
    fun findClustered(
        @Param("snapshotIds") snapshotIds: Collection<UUID>,
    ): List<PositionClusterAssignment>

    /** Assignments in snapshot [snapshotId] whose status is one of [statuses], in no defined order. */
    fun findByIdSnapshotIdAndAssignmentStatusIn(
        snapshotId: UUID,
        statuses: Collection<PositionClusterAssignmentStatus>,
    ): List<PositionClusterAssignment>
}

/**
 * How far preparation of one account's positions has got under one configuration hash; see
 * [PositionContinuationArtifactRepository.countPreparation]. All counts are over the account's distinct positions.
 */
interface PreparationCounts {
    /** Positions whose artifact is COMPLETED, whatever its resolution status. */
    val prepared: Long

    /** Positions whose artifact will not be retried: out of retries and FAILED, or PENDING with an expired lease. */
    val failedFinal: Long

    /** Positions that have an artifact row in any status. */
    val withRow: Long
}

/**
 * Persistence and lease operations for [PositionContinuationArtifact]s, unique per (position, config hash).
 *
 * Each modifying method returns the number of rows changed; 0 means the caller did not get (or no longer holds) the
 * lease. None of them flush or clear the persistence context, so artifacts already loaded in the same context are
 * not refreshed.
 */
interface PositionContinuationArtifactRepository : JpaRepository<PositionContinuationArtifact, UUID> {
    /** The artifact for [positionId] under [configHash], in any status, or `null` if never requested. */
    fun findByPositionIdAndConfigHash(
        positionId: UUID,
        configHash: String,
    ): PositionContinuationArtifact?

    /** Artifacts under [configHash] for those of [positionIds] that have one, in any status and no defined order. */
    fun findByPositionIdInAndConfigHash(
        positionIds: Collection<UUID>,
        configHash: String,
    ): List<PositionContinuationArtifact>

    /**
     * Claims a new artifact for [positionId] and [configHash] as PENDING with zero retries, leased to [leaseToken]
     * until [leaseExpiresAt].
     *
     * Returns 1 on success and 0 when an artifact for the pair already exists (PostgreSQL
     * `ON CONFLICT DO NOTHING`); use [reclaimStaleOrFailed] for an existing row.
     */
    @Modifying
    @Query(
        value =
            "INSERT INTO position_continuation_artifact " +
                "(id, position_id, config_hash, status, lease_token, lease_expires_at, retry_count, created_at, updated_at) " +
                "VALUES (:id, :positionId, :configHash, 'PENDING', :leaseToken, :leaseExpiresAt, 0, :now, :now) " +
                "ON CONFLICT (position_id, config_hash) DO NOTHING",
        nativeQuery = true,
    )
    fun insertPendingIfAbsent(
        @Param("id") id: UUID,
        @Param("positionId") positionId: UUID,
        @Param("configHash") configHash: String,
        @Param("leaseToken") leaseToken: String,
        @Param("leaseExpiresAt") leaseExpiresAt: Instant,
        @Param("now") now: Instant,
    ): Int

    /**
     * Gives every distinct position of account [accountId] that has no artifact under [configHash] a PENDING artifact
     * with no lease and zero retries, in one statement; returns how many rows were created.
     *
     * Rows are inserted in position order so overlapping concurrent seedings take locks in the same order, and an
     * existing row in any status (or another account's) is left untouched (`ON CONFLICT DO NOTHING`). Needs a
     * transaction. `gen_random_uuid()` is built into PostgreSQL and registered as a function on SQLite connections.
     */
    @Modifying
    @Query(
        value =
            "INSERT INTO position_continuation_artifact " +
                "(id, position_id, config_hash, status, retry_count, created_at, updated_at) " +
                "SELECT gen_random_uuid(), p.position_id, :configHash, 'PENDING', 0, :now, :now " +
                "FROM (SELECT DISTINCT position_id FROM position_occurrence " +
                "      WHERE chess_account_id = :accountId ORDER BY position_id) p " +
                // SQLite cannot parse INSERT ... SELECT ... ON CONFLICT without a WHERE clause; PostgreSQL ignores it.
                "WHERE true " +
                "ON CONFLICT (position_id, config_hash) DO NOTHING",
        nativeQuery = true,
    )
    fun seedPendingForAccount(
        @Param("accountId") accountId: UUID,
        @Param("configHash") configHash: String,
        @Param("now") now: Instant,
    ): Int

    /** Ids of account [accountId]'s positions whose artifact under [configHash] is PENDING, in no defined order. */
    @Query(
        "SELECT a.positionId FROM PositionContinuationArtifact a " +
            "WHERE a.configHash = :configHash " +
            "AND a.status = com.chessprobe.domain.clustering.PositionContinuationStatus.PENDING " +
            "AND a.positionId IN (SELECT po.position.id FROM PositionOccurrence po WHERE po.chessAccount.id = :accountId)",
    )
    fun findPendingPositionIdsForAccount(
        @Param("accountId") accountId: UUID,
        @Param("configHash") configHash: String,
    ): List<UUID>

    /**
     * Counts, over account [accountId]'s distinct positions, the artifacts under [configHash] that are COMPLETED,
     * final failures (at least [maxRetries] retries used and FAILED, or PENDING with a lease that expired before
     * [now]) and present in any status.
     */
    @Query(
        "SELECT COUNT(CASE WHEN a.status = com.chessprobe.domain.clustering.PositionContinuationStatus.COMPLETED " +
            "THEN 1 END) AS prepared, " +
            "COUNT(CASE WHEN a.retryCount >= :maxRetries AND (" +
            "a.status = com.chessprobe.domain.clustering.PositionContinuationStatus.FAILED OR " +
            "(a.status = com.chessprobe.domain.clustering.PositionContinuationStatus.PENDING AND a.leaseExpiresAt < :now)) " +
            "THEN 1 END) AS failedFinal, " +
            "COUNT(a) AS withRow " +
            "FROM PositionContinuationArtifact a " +
            "WHERE a.configHash = :configHash " +
            "AND a.positionId IN (SELECT po.position.id FROM PositionOccurrence po WHERE po.chessAccount.id = :accountId)",
    )
    fun countPreparation(
        @Param("accountId") accountId: UUID,
        @Param("configHash") configHash: String,
        @Param("maxRetries") maxRetries: Int,
        @Param("now") now: Instant,
    ): PreparationCounts

    /**
     * Re-leases the existing artifact for [positionId] and [configHash] to [leaseToken] until [leaseExpiresAt],
     * resetting it to PENDING and incrementing its retry count, except that the first claim of a seeded row (PENDING
     * with no lease, see [seedPendingForAccount]) keeps the count at 0: it is not a retry.
     *
     * Only succeeds (returns 1) when the row is FAILED, or PENDING with no lease or a lease that expired before [now],
     * and has fewer than [maxRetries] retries; returns 0 for a completed, actively leased, exhausted or missing
     * artifact.
     */
    @Modifying
    @Query(
        value =
            "UPDATE position_continuation_artifact " +
                "SET status = 'PENDING', " +
                "    lease_token = :leaseToken, " +
                "    lease_expires_at = :leaseExpiresAt, " +
                "    retry_count = CASE WHEN status = 'PENDING' AND lease_expires_at IS NULL " +
                "                       THEN retry_count ELSE retry_count + 1 END, " +
                "    updated_at = :now " +
                "WHERE position_id = :positionId " +
                "  AND config_hash = :configHash " +
                "  AND ((status = 'PENDING' AND (lease_expires_at IS NULL OR lease_expires_at < :now)) OR status = 'FAILED') " +
                "  AND retry_count < :maxRetries",
        nativeQuery = true,
    )
    fun reclaimStaleOrFailed(
        @Param("positionId") positionId: UUID,
        @Param("configHash") configHash: String,
        @Param("leaseToken") leaseToken: String,
        @Param("leaseExpiresAt") leaseExpiresAt: Instant,
        @Param("maxRetries") maxRetries: Int,
        @Param("now") now: Instant,
    ): Int

    /**
     * The current state of the artifact for [positionId] and [configHash], or `null` if none. A projection, so it is
     * read from the database every time and never served from a request's persistence context.
     */
    @Query(
        "SELECT a.id AS id, a.status AS status, a.resolutionStatus AS resolutionStatus, a.resolvedMoves AS resolvedMoves, " +
            "a.achievedDepth AS achievedDepth, a.leaseExpiresAt AS leaseExpiresAt " +
            "FROM PositionContinuationArtifact a WHERE a.positionId = :positionId AND a.configHash = :configHash",
    )
    fun findState(
        @Param("positionId") positionId: UUID,
        @Param("configHash") configHash: String,
    ): ContinuationState?

    /**
     * A user search's claim on an artifact it cannot use: leases it to [leaseToken] until [leaseExpiresAt].
     *
     * Succeeds (returns 1) only when the row is not COMPLETED and resolved, has no live lease, and, unless PENDING, was
     * not written since [requestedAt] (so a result another search just saved is not computed again). The retry limit
     * does not apply and the retry count is not changed. A COMPLETED row stays COMPLETED, so a search never lowers a
     * preparation count; any other row becomes PENDING.
     */
    @Modifying
    @Query(
        value =
            "UPDATE position_continuation_artifact " +
                "SET status = CASE WHEN status = 'COMPLETED' THEN 'COMPLETED' ELSE 'PENDING' END, " +
                "    lease_token = :leaseToken, " +
                "    lease_expires_at = :leaseExpiresAt, " +
                "    updated_at = :now " +
                "WHERE position_id = :positionId " +
                "  AND config_hash = :configHash " +
                "  AND NOT (status = 'COMPLETED' " +
                "           AND COALESCE(resolution_status, '') IN ('RESOLVED_QUIET', 'RESOLVED_TERMINAL')) " +
                "  AND (lease_expires_at IS NULL OR lease_expires_at < :now) " +
                // An expired lease means its holder died, so nothing it started will be saved.
                "  AND (status = 'PENDING' OR lease_expires_at IS NOT NULL OR updated_at < :requestedAt)",
        nativeQuery = true,
    )
    fun claimForQuery(
        @Param("positionId") positionId: UUID,
        @Param("configHash") configHash: String,
        @Param("leaseToken") leaseToken: String,
        @Param("leaseExpiresAt") leaseExpiresAt: Instant,
        @Param("requestedAt") requestedAt: Instant,
        @Param("now") now: Instant,
    ): Int

    /** Releases the lease [leaseToken] holds on artifact [id], changing nothing else; returns 0 when it was lost. */
    @Modifying
    @Query(
        "UPDATE PositionContinuationArtifact a SET a.leaseToken = NULL, a.leaseExpiresAt = NULL, a.updatedAt = :now " +
            "WHERE a.id = :id AND a.leaseToken = :leaseToken",
    )
    fun releaseLease(
        @Param("id") id: UUID,
        @Param("leaseToken") leaseToken: String,
        @Param("now") now: Instant,
    ): Int

    /**
     * Writes the continuation result to artifact [id] and releases its lease, only if it is still leased to
     * [leaseToken]; returns 0 when the lease was lost (reclaimed by another worker or already released).
     */
    @Modifying
    @Query(
        "UPDATE PositionContinuationArtifact a " +
            "SET a.status = :status, " +
            "    a.resolutionStatus = :resolutionStatus, " +
            "    a.achievedDepth = :achievedDepth, " +
            "    a.nominalMoves = :nominalMoves, " +
            "    a.continuationMoves = :continuationMoves, " +
            "    a.resolvedMoves = :resolvedMoves, " +
            "    a.terminalFen = :terminalFen, " +
            "    a.terminationReason = :terminationReason, " +
            "    a.leaseToken = NULL, " +
            "    a.leaseExpiresAt = NULL, " +
            "    a.updatedAt = :now " +
            "WHERE a.id = :id AND a.leaseToken = :leaseToken",
    )
    fun completeLeasedArtifact(
        @Param("id") id: UUID,
        @Param("leaseToken") leaseToken: String,
        @Param("status") status: PositionContinuationStatus,
        @Param("resolutionStatus") resolutionStatus: TacticalResolutionStatus?,
        @Param("achievedDepth") achievedDepth: Int?,
        @Param("nominalMoves") nominalMoves: String?,
        @Param("continuationMoves") continuationMoves: String?,
        @Param("resolvedMoves") resolvedMoves: String?,
        @Param("terminalFen") terminalFen: String?,
        @Param("terminationReason") terminationReason: TerminationReason?,
        @Param("now") now: Instant,
    ): Int

    /**
     * Failure path: writes [status], [resolutionStatus], [terminationReason] (`null` when the cause is not an engine
     * limit) and [errorMessage] to artifact [id] and releases its lease, only if it is still leased to [leaseToken];
     * returns 0 when the lease was lost. The retry count is unchanged.
     */
    @Modifying
    @Query(
        "UPDATE PositionContinuationArtifact a " +
            "SET a.status = :status, " +
            "    a.resolutionStatus = :resolutionStatus, " +
            "    a.terminationReason = :terminationReason, " +
            "    a.errorMessage = :errorMessage, " +
            "    a.leaseToken = NULL, " +
            "    a.leaseExpiresAt = NULL, " +
            "    a.updatedAt = :now " +
            "WHERE a.id = :id AND a.leaseToken = :leaseToken",
    )
    fun failLeasedArtifact(
        @Param("id") id: UUID,
        @Param("leaseToken") leaseToken: String,
        @Param("status") status: PositionContinuationStatus,
        @Param("resolutionStatus") resolutionStatus: TacticalResolutionStatus,
        @Param("terminationReason") terminationReason: TerminationReason?,
        @Param("errorMessage") errorMessage: String?,
        @Param("now") now: Instant,
    ): Int
}
