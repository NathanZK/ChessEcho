package com.chessprobe.service.clustering

import com.chessprobe.config.PositionClusteringProperties
import com.chessprobe.domain.clustering.ClusterType
import com.chessprobe.domain.clustering.PositionCluster
import com.chessprobe.domain.clustering.PositionClusterAssignment
import com.chessprobe.domain.clustering.PositionClusterAssignmentId
import com.chessprobe.domain.clustering.PositionClusterAssignmentStatus
import com.chessprobe.domain.clustering.PositionClusterSnapshot
import com.chessprobe.domain.clustering.PositionClusterSnapshotStatus
import com.chessprobe.repository.ChessAccountRepository
import com.chessprobe.repository.clustering.PositionClusterAssignmentRepository
import com.chessprobe.repository.clustering.PositionClusterRepository
import com.chessprobe.repository.clustering.PositionClusterSnapshotRepository
import com.chessprobe.service.EngineAnalysisOrchestrator
import com.chessprobe.service.similarity.PersonalDynamicCorpusProvider
import com.chessprobe.service.similarity.PersonalPositionCorpusProvider
import com.chessprobe.similarity.DynamicInvertedIndex
import com.chessprobe.similarity.PositionAnalysisOutcome
import com.chessprobe.similarity.PositionDocument
import com.chessprobe.similarity.PositionInvertedIndex
import com.chessprobe.similarity.clustering.ClusterEvaluationResult
import com.chessprobe.similarity.clustering.PositionClusterCentroidEvaluator
import com.chessprobe.similarity.clustering.PositionClusterSimilarityScorer
import com.chessprobe.similarity.clustering.PositionClusterVector
import com.chessprobe.similarity.clustering.PositionLeidenCommunityDetector
import com.chessprobe.similarity.clustering.RelaxedMnnGraphBuilder
import com.fasterxml.jackson.databind.ObjectMapper
import org.springframework.beans.factory.annotation.Value
import org.springframework.stereotype.Service
import org.springframework.transaction.PlatformTransactionManager
import org.springframework.transaction.support.TransactionTemplate
import java.time.Instant
import java.util.UUID
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ConcurrentHashMap
import kotlin.math.ln
import kotlin.math.sqrt

/** The (account, cluster type) generation lock is held by another run; nothing was started. */
class ClusteringInProgressException(
    message: String,
) : IllegalStateException(message)

/**
 * Generates and reads versioned per-account position cluster snapshots (structural or dynamic).
 *
 * Generation loads the account's positions, builds TF-IDF vectors, a relaxed MNN graph, Leiden communities and
 * centroid-pruned clusters, and persists the snapshot, clusters and assignments. A promoted snapshot becomes the
 * only ACTIVE one for its account and type. Each snapshot records the games analysed when its generation started.
 */
@Service
class PositionClusteringService(
    private val snapshotRepository: PositionClusterSnapshotRepository,
    private val clusterRepository: PositionClusterRepository,
    private val assignmentRepository: PositionClusterAssignmentRepository,
    private val accountRepository: ChessAccountRepository,
    private val corpusProvider: PersonalPositionCorpusProvider,
    private val dynamicCorpusProvider: PersonalDynamicCorpusProvider,
    private val properties: PositionClusteringProperties,
    private val objectMapper: ObjectMapper,
    private val transactionManager: PlatformTransactionManager,
    @Value("\${chess.analysis.min-occurrences:5}")
    private val minOccurrences: Long = EngineAnalysisOrchestrator.DEFAULT_MIN_OCCURRENCES,
) {
    private data class AccountLockKey(
        val accountId: UUID,
        val clusterType: ClusterType,
    )

    private val activeAccountLocks = ConcurrentHashMap.newKeySet<AccountLockKey>()
    private val scorer = PositionClusterSimilarityScorer()
    private val graphBuilder = RelaxedMnnGraphBuilder(scorer)
    private val communityDetector = PositionLeidenCommunityDetector()
    private val centroidEvaluator = PositionClusterCentroidEvaluator()

    /** Snapshot statuses whose clusters and assignments are served; any other snapshot reads as empty. */
    companion object {
        /** Black to move after 1. e4 or 1. d4: book replies that would pile up as an opening "weakness" (#829). */
        private val OPENING_REPLY_PLACEMENTS =
            setOf("rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR", "rnbqkbnr/pppppppp/8/8/3P4/8/PPP1PPPP/RNBQKBNR")

        private val COMPLETED_STATUSES =
            setOf(
                PositionClusterSnapshotStatus.ACTIVE,
                PositionClusterSnapshotStatus.SUPERSEDED,
                PositionClusterSnapshotStatus.EXPERIMENTAL,
            )
    }

    /**
     * Runs [block] while holding an in-memory, non-reentrant lock for ([accountId], [clusterType]).
     *
     * The lock is per JVM only. Fails fast instead of waiting.
     *
     * @throws ClusteringInProgressException if a generation for the same account and type is already running.
     */
    fun <T> withAccountLock(
        accountId: UUID,
        clusterType: ClusterType = ClusterType.STRUCTURAL,
        block: () -> T,
    ): T {
        val key = AccountLockKey(accountId, clusterType)
        if (!activeAccountLocks.add(key)) {
            throw ClusteringInProgressException(
                "Clustering generation already in progress for account $accountId and cluster type $clusterType",
            )
        }
        return try {
            block()
        } finally {
            activeAccountLocks.remove(key)
        }
    }

    /** [withAccountLock] for [ClusterType.STRUCTURAL]. */
    fun <T> withAccountLock(
        accountId: UUID,
        block: () -> T,
    ): T = withAccountLock(accountId, ClusterType.STRUCTURAL, block)

    /**
     * Asynchronously (common fork-join pool) generates a new snapshot version under [withAccountLock].
     *
     * The snapshot is written as GENERATING first, then published as ACTIVE (superseding older ACTIVE versions)
     * when [promoteToActive], or as EXPERIMENTAL otherwise. An account with no positions yields an empty
     * snapshot. On failure the snapshot is marked FAILED with the error message and the future completes
     * exceptionally; it also fails if the account does not exist or a generation is already running.
     */
    fun generateClusterSnapshot(
        accountId: UUID,
        clusterType: ClusterType = ClusterType.STRUCTURAL,
        promoteToActive: Boolean = true,
    ): CompletableFuture<PositionClusterSnapshot> =
        CompletableFuture.supplyAsync {
            withAccountLock(accountId, clusterType) {
                executePipeline(accountId, clusterType, promoteToActive)
            }
        }

    /** [generateClusterSnapshot] for [ClusterType.STRUCTURAL]. */
    fun generateClusterSnapshot(
        accountId: UUID,
        promoteToActive: Boolean,
    ): CompletableFuture<PositionClusterSnapshot> = generateClusterSnapshot(accountId, ClusterType.STRUCTURAL, promoteToActive)

    private fun executePipeline(
        accountId: UUID,
        clusterType: ClusterType,
        promoteToActive: Boolean,
    ): PositionClusterSnapshot {
        val account =
            accountRepository.findById(accountId).orElseThrow {
                IllegalArgumentException("Chess account $accountId not found")
            }

        val txTemplate = TransactionTemplate(transactionManager)
        val snapshot =
            txTemplate.execute {
                createInitialSnapshot(accountId, clusterType)
            } ?: throw IllegalStateException("Failed to initialize snapshot")

        return try {
            val positions =
                when (clusterType) {
                    ClusterType.STRUCTURAL -> corpusProvider.loadPersonalPositions(account)
                    ClusterType.DYNAMIC -> dynamicCorpusProvider.loadPersonalDynamicPositions(account)
                }.filterNot { it.canonicalFen.substringBefore(" ") in OPENING_REPLY_PLACEMENTS }
            if (positions.isEmpty()) {
                txTemplate.execute {
                    publishEmptySnapshot(snapshot.id, accountId, promoteToActive)
                } ?: throw IllegalStateException("Failed to publish empty snapshot")
            } else {
                val evaluation = computeClustering(positions, clusterType)
                txTemplate.execute {
                    publishCompletedSnapshot(snapshot.id, accountId, promoteToActive, positions, evaluation)
                } ?: throw IllegalStateException("Failed to publish completed snapshot")
            }
        } catch (e: Exception) {
            txTemplate.execute {
                recordFailure(snapshot.id, e.message ?: "Unknown error")
            }
            throw e
        }
    }

    private fun createInitialSnapshot(
        accountId: UUID,
        clusterType: ClusterType,
    ): PositionClusterSnapshot {
        val maxVersion = snapshotRepository.findMaxVersionByAccountIdAndClusterType(accountId, clusterType)
        val snapshot =
            PositionClusterSnapshot(
                accountId = accountId,
                snapshotVersion = maxVersion + 1,
                clusterType = clusterType,
                status = PositionClusterSnapshotStatus.GENERATING,
                alpha = properties.alpha,
                topK = properties.topK,
                floorThreshold = properties.floorThreshold,
                top1Threshold = properties.top1Threshold,
                resolution = properties.rbResolution,
                centroidThreshold = properties.centroidThreshold,
            )
        val saved = snapshotRepository.save(snapshot)
        // Recorded before positions are loaded, so a game analysed during the build still counts as new.
        snapshotRepository.recordAnalyzedGames(saved.id, accountId, minOccurrences)
        return saved
    }

    private fun publishEmptySnapshot(
        snapshotId: UUID,
        accountId: UUID,
        promoteToActive: Boolean,
    ): PositionClusterSnapshot {
        val snapshot = snapshotRepository.findById(snapshotId).orElseThrow()
        promoteSnapshotIfRequested(snapshot, accountId, promoteToActive)
        snapshot.totalPositions = 0
        snapshot.clusterCount = 0
        snapshot.unassignedCount = 0
        snapshot.analyzedPositionCount = 0
        snapshot.eligiblePositionCount = 0
        snapshot.completedAt = Instant.now()
        return snapshotRepository.save(snapshot)
    }

    /**
     * Makes each of [snapshotIds] (generated with `promoteToActive = false`) the ACTIVE snapshot of its account and
     * type, superseding the previous ones, all in one transaction: either every one is promoted or none is.
     */
    fun promoteSnapshots(snapshotIds: List<UUID>) {
        TransactionTemplate(transactionManager).executeWithoutResult {
            snapshotIds.forEach { id ->
                val snapshot = snapshotRepository.findById(id).orElseThrow()
                promoteSnapshotIfRequested(snapshot, snapshot.accountId, true)
                snapshotRepository.save(snapshot)
            }
        }
    }

    /**
     * Runs the clustering pipeline in memory with the configured properties; no persistence.
     *
     * Structural clustering uses BM25-style IDF and pawn/piece block weighting; dynamic clustering uses
     * [buildDynamicVectors].
     */
    fun computeClustering(
        positions: List<PositionDocument>,
        clusterType: ClusterType = ClusterType.STRUCTURAL,
    ): ClusterEvaluationResult =
        when (clusterType) {
            ClusterType.STRUCTURAL -> computeStructuralClustering(positions)
            ClusterType.DYNAMIC -> computeDynamicClustering(positions)
        }

    private fun computeStructuralClustering(positions: List<PositionDocument>): ClusterEvaluationResult {
        val totalDocs = positions.size
        val dfMap = mutableMapOf<String, Int>()
        positions.forEach { p ->
            p.terms.keys.forEach { t -> dfMap.merge(t, 1, Int::plus) }
        }
        val idfMap =
            dfMap.mapValues { (_, df) ->
                ln(1.0 + ((totalDocs - df + 0.5) / (df + 0.5)))
            }

        val vectors =
            positions.map { doc ->
                scorer.buildVector(
                    positionId = doc.positionId,
                    canonicalFen = doc.canonicalFen,
                    terms = doc.terms,
                    idfs = idfMap,
                    alpha = properties.alpha,
                )
            }

        val invertedIndex = PositionInvertedIndex()
        invertedIndex.index(positions)

        val candidateMap =
            positions.associate { doc ->
                val candidates =
                    invertedIndex.generateCandidates(
                        queryTerms = doc.terms.keys,
                        activeTurn = doc.sideToMove,
                        maxCandidates = properties.candidateLimit,
                        alpha = properties.alpha,
                    )
                doc.positionId to candidates.map { it.positionId }
            }

        val graph =
            graphBuilder.buildGraph(
                vectors = vectors,
                candidateMap = candidateMap,
                topK = properties.topK,
                floorThreshold = properties.floorThreshold,
                top1Threshold = properties.top1Threshold,
            )

        val detectionResult =
            communityDetector.detectCommunities(
                graph = graph,
                rbResolution = properties.rbResolution,
            )

        return centroidEvaluator.evaluateClusters(
            vectors = vectors,
            communityAssignments = detectionResult.assignments,
            centroidThreshold = properties.centroidThreshold,
        )
    }

    private fun computeDynamicClustering(positions: List<PositionDocument>): ClusterEvaluationResult {
        val vectors = buildDynamicVectors(positions)
        val candidateMap = buildDynamicCandidateMap(positions)

        val graph =
            graphBuilder.buildGraph(
                vectors = vectors,
                candidateMap = candidateMap,
                topK = properties.topK,
                floorThreshold = properties.floorThreshold,
                top1Threshold = properties.top1Threshold,
            )

        val detectionResult =
            communityDetector.detectCommunities(
                graph = graph,
                rbResolution = properties.rbResolution,
            )

        return centroidEvaluator.evaluateClusters(
            vectors = vectors,
            communityAssignments = detectionResult.assignments,
            centroidThreshold = properties.centroidThreshold,
        )
    }

    /**
     * Builds one unit-norm TF-IDF vector per position from dynamic (tactical) terms, without pawn/piece blocks.
     *
     * IDF is computed over positions that have terms only. Positions without terms, or whose terms all get zero
     * weight, get an empty zero-norm vector, so they end up as isolates.
     */
    fun buildDynamicVectors(positions: List<PositionDocument>): List<PositionClusterVector> {
        val evaluatedPositions = positions.filter { it.terms.isNotEmpty() }
        val totalDocs = evaluatedPositions.size
        val dfMap = mutableMapOf<String, Int>()
        evaluatedPositions.forEach { p ->
            p.terms.keys.forEach { t -> dfMap.merge(t, 1, Int::plus) }
        }
        val idfMap =
            dfMap.mapValues { (_, df) ->
                ln(1.0 + ((totalDocs - df + 0.5) / (df + 0.5)))
            }

        return positions.map { doc ->
            buildSingleDynamicVector(doc, idfMap)
        }
    }

    private fun buildSingleDynamicVector(
        doc: PositionDocument,
        idfMap: Map<String, Double>,
    ): PositionClusterVector {
        if (doc.terms.isEmpty()) {
            return PositionClusterVector(
                positionId = doc.positionId,
                canonicalFen = doc.canonicalFen,
                rawTerms = emptyMap(),
                weightedTerms = emptyMap(),
                pawnSubvectorNorm = 0.0,
                pieceSubvectorNorm = 0.0,
                totalNorm = 0.0,
            )
        }
        val weighted = mutableMapOf<String, Double>()
        doc.terms.forEach { (term, tf) ->
            val idf = idfMap[term] ?: 0.0
            val w = tf * idf
            if (w > 0.0) weighted[term] = w
        }
        val rawNorm = sqrt(weighted.values.sumOf { it * it })
        if (rawNorm == 0.0) {
            return PositionClusterVector(
                positionId = doc.positionId,
                canonicalFen = doc.canonicalFen,
                rawTerms = doc.terms,
                weightedTerms = emptyMap(),
                pawnSubvectorNorm = 0.0,
                pieceSubvectorNorm = 0.0,
                totalNorm = 0.0,
            )
        }
        val normalized = weighted.mapValues { (_, w) -> w / rawNorm }
        return PositionClusterVector(
            positionId = doc.positionId,
            canonicalFen = doc.canonicalFen,
            rawTerms = doc.terms,
            weightedTerms = normalized,
            pawnSubvectorNorm = 0.0,
            pieceSubvectorNorm = 1.0,
            totalNorm = 1.0,
        )
    }

    private fun buildDynamicCandidateMap(positions: List<PositionDocument>): Map<UUID, List<UUID>> {
        val evaluatedDocs = positions.filter { it.terms.isNotEmpty() }
        if (evaluatedDocs.isEmpty()) return emptyMap()

        val dynamicIndex = DynamicInvertedIndex(evaluatedDocs)
        return positions.associate { doc ->
            if (doc.terms.isEmpty()) {
                doc.positionId to emptyList()
            } else {
                val candidates =
                    dynamicIndex.retrieveCandidates(
                        queryTerms = doc.terms.keys,
                        activeTurn = doc.sideToMove,
                        maxCandidates = properties.candidateLimit,
                    )
                doc.positionId to candidates.map { it.positionId }
            }
        }
    }

    private fun publishCompletedSnapshot(
        snapshotId: UUID,
        accountId: UUID,
        promoteToActive: Boolean,
        positions: List<PositionDocument>,
        evaluation: ClusterEvaluationResult,
    ): PositionClusterSnapshot {
        val clusterIdByIndex = persistClusters(snapshotId, evaluation.clusters)
        val assignments = buildClusterAssignments(snapshotId, evaluation.assignments, clusterIdByIndex, positions)
        assignmentRepository.saveAll(assignments)

        val snapshot = snapshotRepository.findById(snapshotId).orElseThrow()
        promoteSnapshotIfRequested(snapshot, accountId, promoteToActive)

        val unassignedCount =
            evaluation.assignments.count {
                it.status == PositionClusterAssignmentStatus.OUTLIER_EVICTED ||
                    it.status == PositionClusterAssignmentStatus.ISOLATE
            }

        updateSnapshotMetadata(snapshot, positions, evaluation.clusters.size, unassignedCount)
        return snapshotRepository.save(snapshot)
    }

    private fun persistClusters(
        snapshotId: UUID,
        clusters: List<com.chessprobe.similarity.clustering.EvaluatedCluster>,
    ): Map<Int, UUID> {
        val clusterIdByIndex = mutableMapOf<Int, UUID>()
        for (c in clusters) {
            val jsonVector = objectMapper.writeValueAsString(c.centroidVector)
            val clusterEntity =
                PositionCluster(
                    snapshotId = snapshotId,
                    clusterIndex = c.clusterIndex,
                    size = c.size,
                    centroidVector = jsonVector,
                )
            val saved = clusterRepository.save(clusterEntity)
            clusterIdByIndex[c.clusterIndex] = saved.id
        }
        return clusterIdByIndex
    }

    private fun buildClusterAssignments(
        snapshotId: UUID,
        assignments: List<com.chessprobe.similarity.clustering.EvaluatedPositionAssignment>,
        clusterIdByIndex: Map<Int, UUID>,
        positions: List<PositionDocument>,
    ): List<PositionClusterAssignment> {
        val positionsById = positions.associateBy { it.positionId }
        return assignments.map { a ->
            val clusterId = if (a.clusterIndex != null) clusterIdByIndex[a.clusterIndex] else null
            val doc = positionsById[a.positionId]
            val isolationReason = mapIsolationReason(a.status, doc?.analysisOutcome)
            PositionClusterAssignment(
                id = PositionClusterAssignmentId(snapshotId, a.positionId),
                clusterId = clusterId,
                assignmentStatus = a.status,
                isolationReason = isolationReason,
                centroidSimilarity = a.centroidSimilarity,
            )
        }
    }

    private fun mapIsolationReason(
        status: PositionClusterAssignmentStatus,
        outcome: PositionAnalysisOutcome?,
    ): String? =
        when (status) {
            PositionClusterAssignmentStatus.ASSIGNED -> null
            PositionClusterAssignmentStatus.OUTLIER_EVICTED -> "OUTLIER_EVICTION"
            PositionClusterAssignmentStatus.ISOLATE ->
                when (outcome) {
                    PositionAnalysisOutcome.EVALUATED_ZERO_TOKENS -> "ZERO_TOKENS"
                    PositionAnalysisOutcome.INCOMPLETE_RESOLUTION -> "INCOMPLETE_RESOLUTION"
                    PositionAnalysisOutcome.UNANALYZED -> "UNANALYZED"
                    PositionAnalysisOutcome.PENDING -> "PENDING"
                    PositionAnalysisOutcome.FAILED -> "FAILED"
                    PositionAnalysisOutcome.EVALUATED_WITH_TOKENS -> "GRAPH_ISOLATE"
                    null -> "ZERO_TOKENS"
                }
        }

    private fun promoteSnapshotIfRequested(
        snapshot: PositionClusterSnapshot,
        accountId: UUID,
        promoteToActive: Boolean,
    ) {
        if (promoteToActive) {
            snapshotRepository.updateStatusForAccountAndClusterType(
                accountId = accountId,
                clusterType = snapshot.clusterType,
                oldStatus = PositionClusterSnapshotStatus.ACTIVE,
                newStatus = PositionClusterSnapshotStatus.SUPERSEDED,
                currentVersion = snapshot.snapshotVersion,
            )
            snapshot.status = PositionClusterSnapshotStatus.ACTIVE
        } else {
            snapshot.status = PositionClusterSnapshotStatus.EXPERIMENTAL
        }
    }

    private fun updateSnapshotMetadata(
        snapshot: PositionClusterSnapshot,
        positions: List<PositionDocument>,
        clusterCount: Int,
        unassignedCount: Int,
    ) {
        val isDynamic = snapshot.clusterType == ClusterType.DYNAMIC
        snapshot.analyzedPositionCount =
            if (isDynamic) {
                positions.count {
                    it.analysisOutcome == PositionAnalysisOutcome.EVALUATED_WITH_TOKENS ||
                        it.analysisOutcome == PositionAnalysisOutcome.EVALUATED_ZERO_TOKENS ||
                        it.analysisOutcome == PositionAnalysisOutcome.INCOMPLETE_RESOLUTION
                }
            } else {
                positions.size
            }
        snapshot.eligiblePositionCount =
            if (isDynamic) {
                positions.count {
                    it.analysisOutcome == PositionAnalysisOutcome.EVALUATED_WITH_TOKENS ||
                        it.analysisOutcome == PositionAnalysisOutcome.EVALUATED_ZERO_TOKENS
                }
            } else {
                positions.size
            }

        snapshot.totalPositions = positions.size
        snapshot.clusterCount = clusterCount
        snapshot.unassignedCount = unassignedCount
        snapshot.completedAt = Instant.now()
    }

    private fun recordFailure(
        snapshotId: UUID,
        errorMessage: String,
    ): PositionClusterSnapshot {
        val snapshot = snapshotRepository.findById(snapshotId).orElseThrow()
        snapshot.status = PositionClusterSnapshotStatus.FAILED
        snapshot.errorMessage = errorMessage
        snapshot.completedAt = Instant.now()
        return snapshotRepository.save(snapshot)
    }

    /** The account's ACTIVE snapshot of [clusterType], or null if none has been promoted. */
    fun getActiveSnapshot(
        accountId: UUID,
        clusterType: ClusterType = ClusterType.STRUCTURAL,
    ): PositionClusterSnapshot? =
        snapshotRepository.findByAccountIdAndClusterTypeAndStatus(
            accountId,
            clusterType,
            PositionClusterSnapshotStatus.ACTIVE,
        )

    /** [getActiveSnapshot] for [ClusterType.STRUCTURAL]. */
    fun getActiveSnapshot(accountId: UUID): PositionClusterSnapshot? = getActiveSnapshot(accountId, ClusterType.STRUCTURAL)

    /**
     * Returns the ACTIVE snapshot, generating and promoting one synchronously if none exists.
     *
     * Blocks for the full pipeline on a miss; generation failures are rethrown wrapped in a
     * `CompletionException`.
     */
    fun getOrGenerateActiveSnapshot(
        accountId: UUID,
        clusterType: ClusterType = ClusterType.STRUCTURAL,
    ): PositionClusterSnapshot =
        getActiveSnapshot(accountId, clusterType)
            ?: generateClusterSnapshot(accountId, clusterType, promoteToActive = true).join()

    /** Clusters ordered by index; empty if the snapshot is missing, still GENERATING or FAILED. */
    fun getClustersForSnapshot(snapshotId: UUID): List<PositionCluster> {
        val snapshot = snapshotRepository.findById(snapshotId).orElse(null) ?: return emptyList()
        if (snapshot.status !in COMPLETED_STATUSES) return emptyList()
        return clusterRepository.findBySnapshotIdOrderByClusterIndexAsc(snapshotId)
    }

    /** ASSIGNED members of the cluster; does not check the snapshot's status. */
    fun getPositionsForCluster(clusterId: UUID): List<PositionClusterAssignment> = assignmentRepository.findByClusterId(clusterId)

    /** OUTLIER_EVICTED and ISOLATE assignments; empty if the snapshot is missing, still GENERATING or FAILED. */
    fun getUnassignedPositions(snapshotId: UUID): List<PositionClusterAssignment> {
        val snapshot = snapshotRepository.findById(snapshotId).orElse(null) ?: return emptyList()
        if (snapshot.status !in COMPLETED_STATUSES) return emptyList()
        return assignmentRepository.findByIdSnapshotIdAndAssignmentStatusIn(
            snapshotId,
            listOf(PositionClusterAssignmentStatus.OUTLIER_EVICTED, PositionClusterAssignmentStatus.ISOLATE),
        )
    }
}
