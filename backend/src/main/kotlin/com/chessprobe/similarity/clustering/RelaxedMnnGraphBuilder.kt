package com.chessprobe.similarity.clustering

import java.util.UUID

/** Undirected similarity edge; [sourceId] is always the smaller UUID of the pair. */
data class PositionGraphEdge(
    /** Smaller position id of the pair. */
    val sourceId: UUID,
    /** Larger position id of the pair. */
    val targetId: UUID,
    /** Cosine similarity of the two positions, in [0, 1]. */
    val weight: Double,
)

/** Similarity graph over positions; at most one edge per unordered pair. */
data class PositionGraph(
    /** All input positions, including those left without edges. */
    val positions: List<PositionClusterVector>,
    /** Edges between [positions]. */
    val edges: List<PositionGraphEdge>,
)

/**
 * Builds a relaxed mutual-nearest-neighbour graph: an edge joins two positions when they are in each other's
 * top-K with similarity at least the floor, or when one is the other's top-1 neighbour with similarity at least
 * the (higher) top-1 threshold, so strongly similar pairs connect even without mutuality.
 */
class RelaxedMnnGraphBuilder(
    private val similarityScorer: PositionClusterSimilarityScorer = PositionClusterSimilarityScorer(),
) {
    /** A neighbour candidate and its similarity to the position being ranked. */
    data class CandidateRank(
        /** Neighbour candidate. */
        val vector: PositionClusterVector,
        /** Cosine similarity to the ranked position, in [0, 1]. */
        val similarity: Double,
    )

    /**
     * Ranks neighbours for every vector and returns the relaxed MNN graph over [vectors].
     *
     * When [candidateMap] is given, each position is compared only with its listed candidates (unknown ids are
     * ignored; a position with no entry is compared with all others); otherwise all pairs are compared, which is
     * quadratic. Neighbour ties break by canonical FEN, then position id, so the result is deterministic.
     *
     * @param vectors positions to connect; an empty list yields an empty graph.
     * @param candidateMap optional candidate ids to compare per position id; `null` compares all pairs.
     * @param topK neighbourhood size for the mutual top-K test.
     * @param floorThreshold minimum similarity for a mutual top-K edge.
     * @param top1Threshold minimum similarity for a one-sided top-1 edge.
     */
    fun buildGraph(
        vectors: List<PositionClusterVector>,
        candidateMap: Map<UUID, Collection<UUID>>? = null,
        topK: Int = 30,
        floorThreshold: Double = 0.40,
        top1Threshold: Double = 0.65,
    ): PositionGraph {
        if (vectors.isEmpty()) {
            return PositionGraph(emptyList(), emptyList())
        }

        val rankedNeighbors = computeRankedNeighbors(vectors, candidateMap)
        val topKMap =
            rankedNeighbors.mapValues { (_, ranks) ->
                ranks.take(topK).map { it.vector.positionId }.toSet()
            }
        val top1Map = rankedNeighbors.mapValues { (_, ranks) -> ranks.firstOrNull() }

        val edges =
            collectEdges(
                vectors = vectors,
                rankedNeighbors = rankedNeighbors,
                topKMap = topKMap,
                top1Map = top1Map,
                floorThreshold = floorThreshold,
                top1Threshold = top1Threshold,
            )

        return PositionGraph(positions = vectors, edges = edges)
    }

    private fun computeRankedNeighbors(
        vectors: List<PositionClusterVector>,
        candidateMap: Map<UUID, Collection<UUID>>?,
    ): Map<UUID, List<CandidateRank>> {
        val vectorById = vectors.associateBy { it.positionId }
        val result = mutableMapOf<UUID, List<CandidateRank>>()

        for (u in vectors) {
            val candidateIds = candidateMap?.get(u.positionId)
            val candidateVectors =
                if (candidateIds != null) {
                    candidateIds.mapNotNull { vectorById[it] }.filter { it.positionId != u.positionId }
                } else {
                    vectors.filter { it.positionId != u.positionId }
                }

            result[u.positionId] = rankCandidates(u, candidateVectors)
        }
        return result
    }

    private fun rankCandidates(
        u: PositionClusterVector,
        candidates: List<PositionClusterVector>,
    ): List<CandidateRank> =
        candidates
            .map { v ->
                CandidateRank(
                    vector = v,
                    similarity = similarityScorer.cosineSimilarity(u, v),
                )
            }.sortedWith(
                compareByDescending<CandidateRank> { it.similarity }
                    .thenBy { it.vector.canonicalFen }
                    .thenBy { it.vector.positionId },
            )

    private fun collectEdges(
        vectors: List<PositionClusterVector>,
        rankedNeighbors: Map<UUID, List<CandidateRank>>,
        topKMap: Map<UUID, Set<UUID>>,
        top1Map: Map<UUID, CandidateRank?>,
        floorThreshold: Double,
        top1Threshold: Double,
    ): List<PositionGraphEdge> {
        val addedEdges = mutableMapOf<Pair<UUID, UUID>, Double>()

        for (u in vectors) {
            val ranks = rankedNeighbors[u.positionId].orEmpty()
            collectNodeEdges(u, ranks, topKMap, top1Map, floorThreshold, top1Threshold, addedEdges)
        }

        return addedEdges.map { (pair, weight) ->
            PositionGraphEdge(pair.first, pair.second, weight)
        }
    }

    private fun collectNodeEdges(
        u: PositionClusterVector,
        ranks: List<CandidateRank>,
        topKMap: Map<UUID, Set<UUID>>,
        top1Map: Map<UUID, CandidateRank?>,
        floorThreshold: Double,
        top1Threshold: Double,
        addedEdges: MutableMap<Pair<UUID, UUID>, Double>,
    ) {
        for (rank in ranks) {
            val v = rank.vector
            if (u.positionId == v.positionId) continue

            val eligible =
                isEligibleEdge(
                    uId = u.positionId,
                    vId = v.positionId,
                    sim = rank.similarity,
                    topKMap = topKMap,
                    top1Map = top1Map,
                    floorThreshold = floorThreshold,
                    top1Threshold = top1Threshold,
                )

            if (eligible) {
                val key = canonicalPair(u.positionId, v.positionId)
                addedEdges.putIfAbsent(key, rank.similarity)
            }
        }
    }

    private fun isEligibleEdge(
        uId: UUID,
        vId: UUID,
        sim: Double,
        topKMap: Map<UUID, Set<UUID>>,
        top1Map: Map<UUID, CandidateRank?>,
        floorThreshold: Double,
        top1Threshold: Double,
    ): Boolean {
        val isMutualTopK =
            sim >= floorThreshold &&
                topKMap[uId]?.contains(vId) == true &&
                topKMap[vId]?.contains(uId) == true

        if (isMutualTopK) return true

        return sim >= top1Threshold &&
            (
                top1Map[uId]?.vector?.positionId == vId ||
                    top1Map[vId]?.vector?.positionId == uId
            )
    }

    private fun canonicalPair(
        u: UUID,
        v: UUID,
    ): Pair<UUID, UUID> = if (u < v) u to v else v to u
}
