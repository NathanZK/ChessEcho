package com.chessprobe.similarity.clustering

import com.chessprobe.domain.clustering.PositionClusterAssignmentStatus
import java.util.UUID
import kotlin.math.sqrt

typealias ClusterAssignmentStatus = PositionClusterAssignmentStatus

/** Final cluster membership decision for one position. */
data class EvaluatedPositionAssignment(
    /** Position the decision applies to. */
    val positionId: UUID,
    /** Community index the position stays in; null when [status] is not ASSIGNED. */
    val clusterIndex: Int?,
    /** ASSIGNED, OUTLIER_EVICTED (below the centroid threshold) or ISOLATE (no community). */
    val status: PositionClusterAssignmentStatus,
    /** Cosine similarity to the community centroid in [0, 1]; null for isolates. */
    val centroidSimilarity: Double?,
)

/** A community that kept at least one member after outlier eviction. */
data class EvaluatedCluster(
    /** Community index from the detector. */
    val clusterIndex: Int,
    /** Number of retained (ASSIGNED) members; evicted outliers are not counted. */
    val size: Int,
    /** Mean weighted-term vector over all original members (before eviction); only positive terms are kept. */
    val centroidVector: Map<String, Double>,
    /** Retained members, in input order. */
    val memberPositionIds: List<UUID>,
)

/**
 * Centroid-pruned clustering: every input vector appears exactly once in [assignments], while [clusters] holds
 * only communities that kept at least one member. Both lists are empty for empty input.
 */
data class ClusterEvaluationResult(
    /** Non-empty clusters in ascending [EvaluatedCluster.clusterIndex] order. */
    val clusters: List<EvaluatedCluster>,
    /** One assignment per input vector: community members first (by index), then isolates. */
    val assignments: List<EvaluatedPositionAssignment>,
)

/** Prunes Leiden communities by evicting members that are not similar enough to their community centroid. */
class PositionClusterCentroidEvaluator {
    private data class CentroidInfo(
        val terms: Map<String, Double>,
        val norm: Double,
    )

    /**
     * Assigns each vector to its community when its cosine similarity to the community centroid is at least
     * [centroidThreshold], otherwise marks it OUTLIER_EVICTED; vectors with a null or missing community
     * become ISOLATE. A community whose members are all evicted produces no [EvaluatedCluster].
     *
     * Pure and deterministic. Returns an empty result for empty [vectors].
     *
     * @throws IllegalArgumentException if [centroidThreshold] is not finite or outside [0.0, 1.0].
     */
    fun evaluateClusters(
        vectors: List<PositionClusterVector>,
        communityAssignments: Map<UUID, Int?>,
        centroidThreshold: Double = 0.38,
    ): ClusterEvaluationResult {
        require(centroidThreshold.isFinite() && centroidThreshold in 0.0..1.0) {
            "centroidThreshold must be finite and in [0.0, 1.0]"
        }

        if (vectors.isEmpty()) {
            return ClusterEvaluationResult(emptyList(), emptyList())
        }

        val vectorById = vectors.associateBy { it.positionId }
        val clusterMembers = mutableMapOf<Int, MutableList<PositionClusterVector>>()
        val isolates = mutableListOf<UUID>()

        for (v in vectors) {
            val cIdx = communityAssignments[v.positionId]
            if (cIdx != null) {
                clusterMembers.computeIfAbsent(cIdx) { mutableListOf() }.add(v)
            } else {
                isolates.add(v.positionId)
            }
        }

        val evaluatedClusters = mutableListOf<EvaluatedCluster>()
        val assignments = mutableListOf<EvaluatedPositionAssignment>()

        clusterMembers.toSortedMap().forEach { (cIdx, members) ->
            processCluster(cIdx, members, centroidThreshold, evaluatedClusters, assignments)
        }

        isolates.forEach { isoId ->
            assignments.add(
                EvaluatedPositionAssignment(
                    positionId = isoId,
                    clusterIndex = null,
                    status = ClusterAssignmentStatus.ISOLATE,
                    centroidSimilarity = null,
                ),
            )
        }

        return ClusterEvaluationResult(
            clusters = evaluatedClusters,
            assignments = assignments,
        )
    }

    private fun processCluster(
        clusterIndex: Int,
        members: List<PositionClusterVector>,
        centroidThreshold: Double,
        evaluatedClusters: MutableList<EvaluatedCluster>,
        assignments: MutableList<EvaluatedPositionAssignment>,
    ) {
        val centroid = computeCentroid(members)
        val assignedMembers = mutableListOf<UUID>()

        for (u in members) {
            val sim = calculateCentroidSimilarity(u, centroid)
            if (sim >= centroidThreshold) {
                assignedMembers.add(u.positionId)
                assignments.add(
                    EvaluatedPositionAssignment(
                        positionId = u.positionId,
                        clusterIndex = clusterIndex,
                        status = ClusterAssignmentStatus.ASSIGNED,
                        centroidSimilarity = sim,
                    ),
                )
            } else {
                assignments.add(
                    EvaluatedPositionAssignment(
                        positionId = u.positionId,
                        clusterIndex = null,
                        status = ClusterAssignmentStatus.OUTLIER_EVICTED,
                        centroidSimilarity = sim,
                    ),
                )
            }
        }

        if (assignedMembers.isNotEmpty()) {
            evaluatedClusters.add(
                EvaluatedCluster(
                    clusterIndex = clusterIndex,
                    size = assignedMembers.size,
                    centroidVector = centroid.terms,
                    memberPositionIds = assignedMembers,
                ),
            )
        }
    }

    private fun computeCentroid(members: List<PositionClusterVector>): CentroidInfo {
        val kSize = members.size.toDouble()
        val sumTerms = mutableMapOf<String, Double>()

        for (m in members) {
            m.weightedTerms.forEach { (t, w) ->
                sumTerms.merge(t, w, Double::plus)
            }
        }

        val meanTerms = mutableMapOf<String, Double>()
        var sumSquared = 0.0

        sumTerms.forEach { (t, total) ->
            val mean = total / kSize
            if (mean > 0.0) {
                meanTerms[t] = mean
                sumSquared += mean * mean
            }
        }

        return CentroidInfo(
            terms = meanTerms,
            norm = sqrt(sumSquared),
        )
    }

    private fun calculateCentroidSimilarity(
        u: PositionClusterVector,
        centroid: CentroidInfo,
    ): Double {
        if (u.totalNorm == 0.0 || centroid.norm == 0.0) {
            return 0.0
        }

        var dot = 0.0
        u.weightedTerms.forEach { (t, w) ->
            val cw = centroid.terms[t]
            if (cw != null) {
                dot += w * cw
            }
        }

        val denom = u.totalNorm * centroid.norm
        val sim = dot / denom
        return sim.coerceIn(0.0, 1.0)
    }
}
