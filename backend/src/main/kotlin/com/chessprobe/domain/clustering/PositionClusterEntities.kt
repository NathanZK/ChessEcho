package com.chessprobe.domain.clustering

import com.chessprobe.domain.continuation.TerminationReason
import jakarta.persistence.CollectionTable
import jakarta.persistence.Column
import jakarta.persistence.ElementCollection
import jakarta.persistence.Embeddable
import jakarta.persistence.EmbeddedId
import jakarta.persistence.Entity
import jakarta.persistence.EnumType
import jakarta.persistence.Enumerated
import jakarta.persistence.Id
import jakarta.persistence.JoinColumn
import jakarta.persistence.Table
import jakarta.persistence.UniqueConstraint
import org.hibernate.annotations.JdbcTypeCode
import org.hibernate.type.SqlTypes
import java.io.Serializable
import java.time.Instant
import java.util.UUID

/** Feature space a snapshot clusters positions in; each type has its own snapshot versions and ACTIVE snapshot. */
enum class ClusterType {
    /** Static board-structure terms (pawn and piece features) of the position itself. */
    STRUCTURAL,

    /** Terms derived from the position's stored tactical continuation ([PositionContinuationArtifact]). */
    DYNAMIC,
}

/**
 * Lifecycle of a [PositionClusterSnapshot]; clusters and assignments are only served for ACTIVE, SUPERSEDED and
 * EXPERIMENTAL snapshots.
 */
enum class PositionClusterSnapshotStatus {
    /** Generation is in progress; clusters may be incomplete. */
    GENERATING,

    /** The current snapshot for its account and cluster type; promoting a newer one supersedes it. */
    ACTIVE,

    /** A completed snapshot replaced by a newer ACTIVE version. */
    SUPERSEDED,

    /** Generation failed; see [PositionClusterSnapshot.errorMessage]. */
    FAILED,

    /** Completed without promotion to ACTIVE (generated with `promoteToActive = false`). */
    EXPERIMENTAL,
}

/** Outcome of clustering for one position in a snapshot. */
enum class PositionClusterAssignmentStatus {
    /** Member of a cluster with centroid similarity at or above the snapshot's centroid threshold. */
    ASSIGNED,

    /** Its community's centroid was not similar enough, so it was removed from the cluster. */
    OUTLIER_EVICTED,

    /** Had no graph edges (or no usable terms), so it never joined a community. */
    ISOLATE,
}

/**
 * One versioned clustering run for an account and [ClusterType], with the parameters it used and summary counts.
 *
 * Versions increase per (account, type). Parameter columns record the clustering properties at generation time:
 * [alpha] is the pawn-block weight of structural vectors, in [0, 1], and [resolution] the Leiden
 * (Reichardt-Bornholdt) resolution, where higher gives more, smaller clusters.
 *
 * [unassignedCount] counts positions that are OUTLIER_EVICTED or ISOLATE. For DYNAMIC, [analyzedPositionCount]
 * counts positions whose continuation was evaluated (with or without tokens, or incomplete) and
 * [eligiblePositionCount] those evaluated with or without tokens; for STRUCTURAL, both equal [totalPositions].
 * [completedAt] is when generation finished or failed; null while GENERATING.
 * [analyzedGameIds] are the account's games that were analysed when generation started.
 */
@Entity
@Table(
    name = "position_cluster_snapshot",
    uniqueConstraints = [
        UniqueConstraint(
            name = "uk_position_cluster_snapshot_account_type_version",
            columnNames = ["account_id", "cluster_type", "snapshot_version"],
        ),
    ],
)
class PositionClusterSnapshot(
    @Id
    val id: UUID = UUID.randomUUID(),
    @Column(name = "account_id", nullable = false)
    val accountId: UUID,
    @Column(name = "snapshot_version", nullable = false)
    val snapshotVersion: Int,
    @Enumerated(EnumType.STRING)
    @Column(name = "cluster_type", nullable = false)
    val clusterType: ClusterType = ClusterType.STRUCTURAL,
    @Enumerated(EnumType.STRING)
    @Column(name = "status", nullable = false)
    var status: PositionClusterSnapshotStatus = PositionClusterSnapshotStatus.GENERATING,
    @Column(name = "alpha", nullable = false)
    val alpha: Double = 0.60,
    @Column(name = "top_k", nullable = false)
    val topK: Int = 30,
    @Column(name = "floor_threshold", nullable = false)
    val floorThreshold: Double = 0.40,
    @Column(name = "top1_threshold", nullable = false)
    val top1Threshold: Double = 0.65,
    @Column(name = "resolution", nullable = false)
    val resolution: Double = 1.25,
    @Column(name = "centroid_threshold", nullable = false)
    val centroidThreshold: Double = 0.38,
    @Column(name = "total_positions", nullable = false)
    var totalPositions: Int = 0,
    @Column(name = "cluster_count", nullable = false)
    var clusterCount: Int = 0,
    @Column(name = "unassigned_count", nullable = false)
    var unassignedCount: Int = 0,
    @Column(name = "analyzed_position_count", nullable = false)
    var analyzedPositionCount: Int = 0,
    @Column(name = "eligible_position_count", nullable = false)
    var eligiblePositionCount: Int = 0,
    @Column(name = "created_at", nullable = false)
    val createdAt: Instant = Instant.now(),
    @Column(name = "completed_at")
    var completedAt: Instant? = null,
    @Column(name = "error_message")
    var errorMessage: String? = null,
    @ElementCollection
    @CollectionTable(name = "position_cluster_snapshot_game", joinColumns = [JoinColumn(name = "snapshot_id")])
    @Column(name = "game_id", nullable = false)
    val analyzedGameIds: MutableSet<UUID> = mutableSetOf(),
)

/**
 * A cluster in a snapshot, unique per (snapshot, cluster index).
 *
 * [size] is the number of ASSIGNED member positions; [centroidVector] is a JSON object of term to mean weight over
 * the community's original members.
 */
@Entity
@Table(
    name = "position_cluster",
    uniqueConstraints = [
        UniqueConstraint(
            name = "uk_position_cluster_snapshot_index",
            columnNames = ["snapshot_id", "cluster_index"],
        ),
    ],
)
class PositionCluster(
    @Id
    val id: UUID = UUID.randomUUID(),
    @Column(name = "snapshot_id", nullable = false)
    val snapshotId: UUID,
    @Column(name = "cluster_index", nullable = false)
    val clusterIndex: Int,
    @Column(name = "size", nullable = false)
    val size: Int,
    @JdbcTypeCode(SqlTypes.JSON)
    @Column(name = "centroid_vector", nullable = false)
    val centroidVector: String,
    @Column(name = "created_at", nullable = false)
    val createdAt: Instant = Instant.now(),
)

/** Composite key of [PositionClusterAssignment]: one assignment per position per snapshot. */
@Embeddable
data class PositionClusterAssignmentId(
    @Column(name = "snapshot_id", nullable = false)
    val snapshotId: UUID = UUID.randomUUID(),
    @Column(name = "position_id", nullable = false)
    val positionId: UUID = UUID.randomUUID(),
) : Serializable

/**
 * A position's clustering outcome in one snapshot.
 *
 * [clusterId] is the [PositionCluster], null unless [assignmentStatus] is ASSIGNED. [isolationReason] says why the
 * position is unassigned (`OUTLIER_EVICTION`, `GRAPH_ISOLATE`, `ZERO_TOKENS`, or the position's analysis outcome);
 * null when ASSIGNED. [centroidSimilarity] is the cosine similarity to its community centroid in [0, 1]; null for
 * isolates.
 */
@Entity
@Table(name = "position_cluster_assignment")
class PositionClusterAssignment(
    @EmbeddedId
    val id: PositionClusterAssignmentId,
    @Column(name = "cluster_id")
    val clusterId: UUID? = null,
    @Enumerated(EnumType.STRING)
    @Column(name = "assignment_status", nullable = false)
    val assignmentStatus: PositionClusterAssignmentStatus,
    @Column(name = "isolation_reason")
    val isolationReason: String? = null,
    @Column(name = "centroid_similarity")
    val centroidSimilarity: Double? = null,
) {
    val snapshotId: UUID get() = id.snapshotId
    val positionId: UUID get() = id.positionId
}

/** Processing state of a [PositionContinuationArtifact]. */
enum class PositionContinuationStatus {
    /** Claimed by a worker under a lease, or awaiting reclaim after the lease expires. */
    PENDING,

    /** Continuation stored; reused for the same config hash and never recomputed. */
    COMPLETED,

    /** The engine timed out or errored, or the computation threw; reclaimable until the retry limit is reached. */
    FAILED,
}

/** How a tactical continuation ended, derived from its [TerminationReason]. */
enum class TacticalResolutionStatus {
    /** The forcing line ended in a quiet position (QUIET_STOP). */
    RESOLVED_QUIET,

    /** The line ended in checkmate, stalemate or a draw (TERMINAL). */
    RESOLVED_TERMINAL,

    /** A search or replay limit stopped the line before it resolved (PV_EXHAUSTED, PLY_LIMIT, NODE_LIMIT). */
    INCOMPLETE_LIMIT,

    /** The engine timed out or failed, or the computation threw; the artifact is stored as FAILED. */
    OPERATIONAL_FAILURE,
}

/**
 * Cached tactical continuation of a position under one engine/search configuration, unique per
 * (position, config hash). Written by `DynamicContinuationCoordinator` and read for dynamic clustering.
 *
 * [configHash] is the hex SHA-256 of the engine and search settings
 * (`DynamicContinuationCoordinator.computeConfigHash`). [nominalMoves] holds the space-separated UCI moves of the
 * nominal PV, [continuationMoves] those of the forcing continuation after it, and [resolvedMoves] both in sequence.
 *
 * [leaseToken] identifies the owner of the current lease (null when not leased); only the holder may complete or
 * fail the artifact. After [leaseExpiresAt] a PENDING artifact may be reclaimed by another worker. [retryCount]
 * counts reclaims so far and is capped by the coordinator's retry limit.
 */
@Entity
@Table(
    name = "position_continuation_artifact",
    uniqueConstraints = [
        UniqueConstraint(
            name = "uk_position_continuation_config",
            columnNames = ["position_id", "config_hash"],
        ),
    ],
)
class PositionContinuationArtifact(
    @Id
    val id: UUID = UUID.randomUUID(),
    @Column(name = "position_id", nullable = false)
    val positionId: UUID,
    @Column(name = "config_hash", nullable = false, length = 64)
    val configHash: String,
    @Enumerated(EnumType.STRING)
    @Column(name = "status", nullable = false, length = 20)
    var status: PositionContinuationStatus = PositionContinuationStatus.PENDING,
    @Enumerated(EnumType.STRING)
    @Column(name = "resolution_status", length = 30)
    var resolutionStatus: TacticalResolutionStatus? = null,
    @Column(name = "achieved_depth")
    var achievedDepth: Int? = null,
    @Column(name = "nominal_moves", length = 255)
    var nominalMoves: String? = null,
    @Column(name = "continuation_moves", length = 255)
    var continuationMoves: String? = null,
    @Column(name = "resolved_moves", length = 512)
    var resolvedMoves: String? = null,
    @Column(name = "terminal_fen")
    var terminalFen: String? = null,
    @Enumerated(EnumType.STRING)
    @Column(name = "termination_reason", length = 30)
    var terminationReason: TerminationReason? = null,
    @Column(name = "lease_token", length = 64)
    var leaseToken: String? = null,
    @Column(name = "lease_expires_at")
    var leaseExpiresAt: Instant? = null,
    @Column(name = "retry_count", nullable = false)
    var retryCount: Int = 0,
    @Column(name = "error_message", length = 500)
    var errorMessage: String? = null,
    @Column(name = "created_at", nullable = false)
    val createdAt: Instant = Instant.now(),
    @Column(name = "updated_at", nullable = false)
    var updatedAt: Instant = Instant.now(),
)
