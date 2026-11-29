package com.chessprobe.config

import org.springframework.beans.factory.InitializingBean
import org.springframework.boot.context.properties.ConfigurationProperties

/**
 * Tuning for recurring-position clustering, bound from `chessprobe.clustering.*` and read by
 * `PositionClusteringService`.
 *
 * Validated at startup ([validate] via `afterPropertiesSet`); an out-of-range value fails context
 * startup with an [IllegalArgumentException] instead of clustering with bad parameters. All
 * similarities below are cosine similarities in [0.0, 1.0].
 *
 * @property alpha Share of each position vector's weight given to pawn-structure tokens; pieces get
 *   `1 - alpha`. Applies to the static (pawn/piece token) clustering path only. In [0.0, 1.0].
 * @property topK Ranked neighbours kept per position; an edge needs both positions in each other's
 *   top [topK] (a mutual nearest neighbour). In 25..40.
 * @property candidateLimit Maximum candidates retrieved from the inverted index per position before
 *   similarity ranking. In 50..500.
 * @property floorThreshold Minimum similarity for a mutual top-[topK] edge. In [0.0, 1.0].
 * @property top1Threshold Minimum similarity for an edge to a position's single nearest neighbour
 *   when the pair is not mutual top-[topK]. In [0.0, 1.0].
 * @property rbResolution Leiden resolution (Reichardt-Bornholdt); higher values give more, smaller
 *   communities. Must be finite and > 0.
 * @property centroidThreshold Minimum similarity to its community centroid for a position to stay
 *   assigned to that cluster; positions below it are left unassigned. In [0.0, 1.0].
 */
@ConfigurationProperties(prefix = "chessprobe.clustering")
data class PositionClusteringProperties(
    val alpha: Double = 0.60,
    val topK: Int = 30,
    val candidateLimit: Int = 200,
    val floorThreshold: Double = 0.40,
    val top1Threshold: Double = 0.65,
    val rbResolution: Double = 1.25,
    val centroidThreshold: Double = 0.38,
) : InitializingBean {
    override fun afterPropertiesSet() {
        validate()
    }

    /** Checks every range listed on the class; throws [IllegalArgumentException] on the first violation. */
    fun validate() {
        require(alpha.isFinite() && alpha in 0.0..1.0) { "alpha must be finite and in [0.0, 1.0]" }
        require(topK in 25..40) { "topK must be in [25, 40]" }
        require(candidateLimit in 50..500) { "candidateLimit must be in [50, 500]" }
        require(floorThreshold.isFinite() && floorThreshold in 0.0..1.0) { "floorThreshold must be in [0.0, 1.0]" }
        require(top1Threshold.isFinite() && top1Threshold in 0.0..1.0) { "top1Threshold must be in [0.0, 1.0]" }
        require(rbResolution.isFinite() && rbResolution > 0.0) { "rbResolution must be positive and finite" }
        require(centroidThreshold.isFinite() && centroidThreshold in 0.0..1.0) { "centroidThreshold must be in [0.0, 1.0]" }
    }
}
