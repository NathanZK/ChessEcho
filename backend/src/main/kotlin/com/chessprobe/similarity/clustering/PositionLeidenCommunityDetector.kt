package com.chessprobe.similarity.clustering

import nl.cwts.networkanalysis.LeidenAlgorithm
import nl.cwts.networkanalysis.Network
import nl.cwts.util.LargeDoubleArray
import nl.cwts.util.LargeIntArray
import java.util.Random
import java.util.UUID

/**
 * Leiden partition of a position graph: one entry per graph position (empty only for an empty graph).
 * Community indices are labels only: isolates are reported as null but still hold a Leiden label, so the
 * returned indices may have gaps.
 */
data class CommunityDetectionResult(
    /** Community index per position; null for positions with no edges (isolates). */
    val assignments: Map<UUID, Int?>,
    /** CPM quality of the clustering as reported by the Leiden algorithm; 0.0 when no edges exist. */
    val quality: Double,
)

/** Partitions a [PositionGraph] into communities with the CWTS Leiden algorithm (CPM objective). */
class PositionLeidenCommunityDetector {
    /** Leiden run parameters; fixed so clustering is reproducible across runs. */
    companion object {
        /** Leiden iterations per run. */
        const val DEFAULT_ITERATIONS = 10

        /** Leiden refinement randomness. */
        const val DEFAULT_RANDOMNESS = 0.01

        /** Fixed default seed so repeated runs over the same graph give the same communities. */
        const val DEFAULT_SEED = 42L
    }

    /**
     * Runs Leiden with CPM resolution `rbResolution / 2m` (m = total edge weight), which makes [rbResolution]
     * behave like a Reichardt-Bornholdt resolution: higher values give more, smaller communities.
     *
     * Positions without edges are isolates (null). An empty graph returns no assignments; a graph with no
     * edge weight marks every position an isolate. Deterministic for a given [randomSeed].
     *
     * @throws IllegalArgumentException if [rbResolution] is not finite and positive, or an edge references a
     * position not in the graph.
     */
    fun detectCommunities(
        graph: PositionGraph,
        rbResolution: Double,
        randomSeed: Long = DEFAULT_SEED,
    ): CommunityDetectionResult {
        require(rbResolution.isFinite() && rbResolution > 0.0) { "rbResolution must be positive and finite" }

        val positions = graph.positions
        if (positions.isEmpty()) {
            return CommunityDetectionResult(emptyMap(), 0.0)
        }

        val m = graph.edges.sumOf { it.weight }
        val twoM = 2.0 * m

        // Zero-edge guard: If total graph weight 2m == 0.0, community detection is bypassed;
        // all positions are marked isolates (cluster_id = null).
        if (twoM <= 0.0 || graph.edges.isEmpty()) {
            val allIsolates = positions.associate { it.positionId to null }
            return CommunityDetectionResult(allIsolates, 0.0)
        }

        val network = buildCwtsNetwork(positions, graph.edges)
        val cpmResolution = rbResolution / twoM

        val algorithm =
            LeidenAlgorithm(
                cpmResolution,
                DEFAULT_ITERATIONS,
                DEFAULT_RANDOMNESS,
                Random(randomSeed),
            )

        val clustering = algorithm.findClustering(network)
        val quality = algorithm.calcQuality(network, clustering)

        val assignments = mutableMapOf<UUID, Int?>()
        val clusters = clustering.clusters

        for (i in positions.indices) {
            val posId = positions[i].positionId
            if (network.getNNeighbors(i) == 0) {
                assignments[posId] = null
            } else {
                assignments[posId] = clusters[i]
            }
        }

        return CommunityDetectionResult(
            assignments = assignments,
            quality = quality,
        )
    }

    private fun buildCwtsNetwork(
        positions: List<PositionClusterVector>,
        edges: List<PositionGraphEdge>,
    ): Network {
        val idToNodeIndex = positions.mapIndexed { index, pos -> pos.positionId to index }.toMap()
        val nEdges = edges.size
        val sourceNodes = IntArray(nEdges)
        val targetNodes = IntArray(nEdges)
        val weights = DoubleArray(nEdges)

        edges.forEachIndexed { i, edge ->
            val uIdx = requireNotNull(idToNodeIndex[edge.sourceId]) { "Unknown source ${edge.sourceId}" }
            val vIdx = requireNotNull(idToNodeIndex[edge.targetId]) { "Unknown target ${edge.targetId}" }
            sourceNodes[i] = uIdx
            targetNodes[i] = vIdx
            weights[i] = edge.weight
        }

        val edgeArrays =
            arrayOf(
                LargeIntArray(sourceNodes),
                LargeIntArray(targetNodes),
            )
        val edgeWeightsArray = LargeDoubleArray(weights)

        return Network(
            positions.size,
            true, // setNodeWeightsToTotalEdgeWeights
            edgeArrays,
            edgeWeightsArray,
            false, // sortedEdges
            true, // checkIntegrity
        )
    }
}
