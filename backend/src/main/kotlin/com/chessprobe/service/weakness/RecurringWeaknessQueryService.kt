package com.chessprobe.service.weakness

import com.chessprobe.domain.ChessAccount
import com.chessprobe.domain.CommunityPatternClassification
import com.chessprobe.domain.DecisionSeverity
import com.chessprobe.domain.EngineAnalysis
import com.chessprobe.domain.EvaluationLossSeverity
import com.chessprobe.domain.PositionOccurrence
import com.chessprobe.domain.TimeControl
import com.chessprobe.domain.clustering.ClusterType
import com.chessprobe.domain.clustering.PositionClusterSnapshotStatus
import com.chessprobe.dto.AcceptableMove
import com.chessprobe.dto.ClusterFreshnessResponse
import com.chessprobe.dto.ClusterMemberPositionDto
import com.chessprobe.dto.ClusterMemberPositionsResponse
import com.chessprobe.dto.ClusterOccurrenceDto
import com.chessprobe.dto.ClusterTypeFreshness
import com.chessprobe.dto.RecurringWeaknessResponse
import com.chessprobe.repository.EngineAnalysisRepository
import com.chessprobe.repository.GameRepository
import com.chessprobe.repository.PositionOccurrenceRepository
import com.chessprobe.repository.clustering.PositionClusterAssignmentRepository
import com.chessprobe.repository.clustering.PositionClusterRepository
import com.chessprobe.repository.clustering.PositionClusterSnapshotRepository
import com.chessprobe.service.DecisionTimingPolicy
import com.chessprobe.service.EngineAnalysisOrchestrator
import com.chessprobe.service.EvaluationLossPolicy
import com.chessprobe.service.GameReviewReader
import com.chessprobe.service.clustering.CommunityWeaknessProfile
import com.chessprobe.service.clustering.CommunityWeaknessService
import org.springframework.beans.factory.annotation.Value
import org.springframework.http.HttpStatus
import org.springframework.stereotype.Service
import org.springframework.transaction.annotation.Transactional
import org.springframework.web.server.ResponseStatusException
import java.util.UUID

/**
 * Reads recurring weaknesses from the ACTIVE cluster snapshots. Nothing here is cached or depends on a discovery job,
 * so results survive restarts and imports. Statistics cover every current occurrence of a cluster's member positions.
 */
@Service
class RecurringWeaknessQueryService(
    private val occurrenceRepository: PositionOccurrenceRepository,
    private val engineAnalysisRepository: EngineAnalysisRepository,
    private val snapshotRepository: PositionClusterSnapshotRepository,
    private val clusterRepository: PositionClusterRepository,
    private val assignmentRepository: PositionClusterAssignmentRepository,
    private val gameRepository: GameRepository,
    private val communityWeaknessService: CommunityWeaknessService,
    private val decisionTimingPolicy: DecisionTimingPolicy,
    private val gameReviewReader: GameReviewReader,
    @Value("\${chess.analysis.min-occurrences:5}")
    private val minOccurrences: Long = EngineAnalysisOrchestrator.DEFAULT_MIN_OCCURRENCES,
) {
    /**
     * The account's recurring weaknesses (clusters of at least [MIN_COMMUNITY_SIZE] positions seen in two or more
     * games), both types unless [clusterType] is given.
     *
     * Ordered by mean mistake loss, highest first and clusters without an error last; ties by total occurrences, more
     * first, then cluster id. Issues a fixed number of queries whatever the number of clusters.
     */
    @Transactional(readOnly = true)
    fun getRecurringWeaknesses(
        account: ChessAccount,
        clusterType: ClusterType? = null,
    ): List<RecurringWeaknessResponse> = loadRanked(account, clusterType).clusters.map { it.weakness }

    /** [getRecurringWeaknesses] with the occurrences and analyses its statistics came from; same queries and order. */
    internal fun loadRanked(
        account: ChessAccount,
        clusterType: ClusterType? = null,
    ): RankedWeaknesses {
        val snapshots =
            snapshotRepository
                .findAllByAccountIdAndStatus(account.id, PositionClusterSnapshotStatus.ACTIVE)
                .filter { clusterType == null || it.clusterType == clusterType }
        if (snapshots.isEmpty()) return RankedWeaknesses(emptyList(), emptyMap())

        val snapshotIds = snapshots.map { it.id }
        val typeBySnapshot = snapshots.associate { it.id to it.clusterType }
        val clusters = clusterRepository.findBySnapshotIdIn(snapshotIds).filter { it.size >= MIN_COMMUNITY_SIZE }
        val assignments = assignmentRepository.findClustered(snapshotIds)
        val positionIdsByCluster = assignments.groupBy({ it.clusterId }, { it.id.positionId })
        val clusterIdsByPosition = assignments.groupBy({ it.id.positionId }, { it.clusterId })

        // Games, then occurrences, then analyses: each later row resolves its references from the persistence context.
        gameRepository.findClusteredGames(account.id, snapshotIds)
        val occurrencesByCluster = mutableMapOf<UUID?, MutableList<PositionOccurrence>>()
        occurrenceRepository.findClusteredOccurrences(account.id, snapshotIds).forEach { occurrence ->
            clusterIdsByPosition[occurrence.position.id].orEmpty().forEach {
                occurrencesByCluster.getOrPut(it) { mutableListOf() }.add(occurrence)
            }
        }
        val analyses = engineAnalysisRepository.findClusteredWithMoveEvaluations(snapshotIds).associateBy { it.position.id }

        val ranked =
            clusters.mapNotNull { cluster ->
                // Newest first, so the card's position is the first row of its positions list (#828).
                val occurrences = occurrencesByCluster[cluster.id] ?: return@mapNotNull null
                val losses = occurrences.associate { it.id to clusterLossOf(it.movePlayed, analyses[it.position.id]) }
                val profile = communityWeaknessService.profileCommunity(cluster, occurrences, losses, account.username)
                if (profile == null || profile.classification != CommunityPatternClassification.RECURRING_WEAKNESS) {
                    return@mapNotNull null
                }
                val weakness =
                    toWeaknessResponse(
                        profile = profile,
                        clusterType = typeBySnapshot.getValue(cluster.snapshotId),
                        representativeFen = occurrences.first().position.fen,
                        playablePositionCount =
                            positionIdsByCluster[cluster.id].orEmpty().count { !analyses[it]?.bestMove.isNullOrBlank() },
                    )
                RankedCluster(weakness, occurrences)
            }
        return RankedWeaknesses(ranked.sortedWith(compareBy(RANKING) { it.weakness }), analyses)
    }

    /**
     * Which cluster types are built, when, and how many analysed games the older snapshot does not include. See
     * [ClusterFreshnessResponse].
     */
    @Transactional(readOnly = true)
    fun getFreshness(account: ChessAccount): ClusterFreshnessResponse {
        val active =
            snapshotRepository
                .findAllByAccountIdAndStatus(account.id, PositionClusterSnapshotStatus.ACTIVE)
                .associateBy { it.clusterType }
        val built = active.size == ClusterType.entries.size
        val older = if (built) active.values.minByOrNull { it.completedAt ?: it.createdAt } else null
        return ClusterFreshnessResponse(
            types = ClusterType.entries.associateWith { ClusterTypeFreshness(it in active, active[it]?.completedAt) },
            built = built,
            completedAt = older?.completedAt,
            newAnalyzedGames =
                older?.let { snapshot ->
                    gameRepository.findAnalyzedGameIds(account.id, minOccurrences).count { it !in snapshot.analyzedGameIds }
                },
        )
    }

    /** Account owning the cluster's snapshot, or null if the cluster or snapshot does not exist. */
    fun getClusterAccountId(clusterId: UUID): UUID? {
        val cluster = clusterRepository.findById(clusterId).orElse(null) ?: return null
        val snapshot = snapshotRepository.findById(cluster.snapshotId).orElse(null) ?: return null
        return snapshot.accountId
    }

    /**
     * Pages through the cluster's member positions the account has played, each with all of its occurrences,
     * engine-derived target move and acceptable moves (eval loss <= 0.80 pawns). Positions are ordered by their
     * newest occurrence.
     *
     * [page] is 0-based and pages positions. With [playableOnly], positions without an engine best move are skipped.
     * Each occurrence's `gameAnalysed` is resolved for the returned page's games only, in one batch.
     *
     * @throws ResponseStatusException 404 if the cluster is unknown, belongs to another account, or its snapshot was
     *   never promoted.
     * @throws ClusterSupersededException if a rebuild replaced the cluster's snapshot.
     */
    @Transactional(readOnly = true)
    fun getClusterPositions(
        clusterId: UUID,
        account: ChessAccount,
        page: Int = 0,
        size: Int = 20,
        playableOnly: Boolean = false,
    ): ClusterMemberPositionsResponse {
        requireActiveCluster(clusterId, account)

        val positionIds = assignmentRepository.findByClusterId(clusterId).map { it.positionId }.distinct()
        if (positionIds.isEmpty()) return paginatePositions(emptyList(), page, size)

        val occurrences = occurrenceRepository.findAllByChessAccountIdAndPositionIdIn(account.id, positionIds)
        val analyses =
            engineAnalysisRepository
                .findByPositionIdInWithMoveEvaluations(positionIds.toSet())
                .associateBy { it.position.id }

        val rows =
            occurrences
                .groupBy { it.position.id }
                .mapNotNull { (positionId, played) -> toPositionRow(played, analyses[positionId], playableOnly) }

        val paged = paginatePositions(rows, page, size)
        val gamesById = occurrences.associate { it.game.id to it.game }
        val pageGames = paged.positions.flatMap { row -> row.occurrences.map { gamesById.getValue(it.gameId) } }
        val analysed = gameReviewReader.analysedGameIds(pageGames, account)
        return paged.copy(
            positions =
                paged.positions.map { row ->
                    row.copy(occurrences = row.occurrences.map { it.copy(gameAnalysed = it.gameId in analysed) })
                },
        )
    }

    /** Throws as [getClusterPositions] does unless [clusterId] is a cluster of the account's active snapshots. */
    internal fun requireActiveCluster(
        clusterId: UUID,
        account: ChessAccount,
    ) {
        val cluster = clusterRepository.findById(clusterId).orElse(null) ?: throw clusterNotFound(clusterId)
        val snapshot = snapshotRepository.findById(cluster.snapshotId).orElse(null) ?: throw clusterNotFound(clusterId)
        if (snapshot.accountId != account.id) throw clusterNotFound(clusterId)
        if (snapshot.status == PositionClusterSnapshotStatus.SUPERSEDED) throw ClusterSupersededException(clusterId)
        if (snapshot.status != PositionClusterSnapshotStatus.ACTIVE) throw clusterNotFound(clusterId)
    }

    private fun clusterNotFound(clusterId: UUID) = ResponseStatusException(HttpStatus.NOT_FOUND, "Cluster $clusterId not found")

    /** [played] holds one position's occurrences, newest first. */
    private fun toPositionRow(
        played: List<PositionOccurrence>,
        analysis: EngineAnalysis?,
        playableOnly: Boolean,
    ): ClusterMemberPositionDto? {
        val hasAnalysis = !analysis?.bestMove.isNullOrBlank()
        if (playableOnly && !hasAnalysis) return null

        val occurrences =
            played.map { occurrence ->
                val loss = clusterLossOf(occurrence.movePlayed, analysis)
                ClusterOccurrenceDto(
                    gameId = occurrence.game.id,
                    platformGameId = occurrence.game.platformGameId,
                    plyNumber = occurrence.plyNumber,
                    playedAt = occurrence.game.playedAt,
                    movePlayed = occurrence.movePlayed,
                    evalLoss = loss,
                    severity = EvaluationLossPolicy.classify(loss),
                )
            }
        val latest = played.first()
        val timeControl = TimeControl.fromExternal(latest.game.timeControl)

        return ClusterMemberPositionDto(
            positionId = latest.position.id,
            fen = latest.position.fen,
            playerColor = latest.playerColor,
            movePlayed = latest.movePlayed,
            targetMove = analysis?.bestMove,
            acceptableMoves = if (hasAnalysis) acceptableMoves(analysis) else null,
            evalLoss = occurrences.first().evalLoss,
            mistakeSeverity = occurrences.first().severity,
            decisionTimeMs = latest.decisionTimeMs,
            decisionSeverity =
                latest.decisionTimeMs?.let { decisionTimingPolicy.classify(timeControl, it) } ?: DecisionSeverity.UNKNOWN,
            timeControl = latest.game.timeControl?.uppercase(),
            gameId = latest.game.id,
            platformGameId = latest.game.platformGameId,
            plyNumber = latest.plyNumber,
            occurrenceCount = occurrences.size,
            lastPlayedAt = latest.game.playedAt,
            headlineBand =
                occurrences.map { it.severity }.filter { it != EvaluationLossSeverity.UNEVALUATED }.maxOrNull(),
            occurrences = occurrences,
        )
    }

    /** Listing rules shared by the reads: the cluster size floor and the ranking. */
    private companion object {
        const val MIN_COMMUNITY_SIZE = 10

        val RANKING: Comparator<RecurringWeaknessResponse> =
            compareBy<RecurringWeaknessResponse, Double?>(nullsLast(reverseOrder())) { it.meanMistakeLoss }
                .thenByDescending { it.totalOccurrences }
                .thenBy { it.clusterId.toString() }
    }
}

/** One listed weakness and every occurrence of its member positions, newest first. */
internal class RankedCluster(
    val weakness: RecurringWeaknessResponse,
    val occurrences: List<PositionOccurrence>,
)

/** The account's weaknesses in ranking order, with its member positions' analyses by position id. */
internal class RankedWeaknesses(
    val clusters: List<RankedCluster>,
    val analyses: Map<UUID, EngineAnalysis>,
)

private const val ACCEPTABLE_LOSS = 0.80

/** The evaluated moves losing at most 0.80 pawns; null without an analysis. */
internal fun acceptableMoves(analysis: EngineAnalysis?): List<AcceptableMove>? =
    analysis
        ?.moveEvaluations
        ?.filter { (it.evalLossFromBest ?: Double.MAX_VALUE) <= ACCEPTABLE_LOSS }
        ?.map { AcceptableMove(it.move, it.evalLossFromBest ?: 0.0) }

/** A cluster occurrence's loss in pawns: the stored engine loss of [movePlayed], null when unevaluated. */
internal fun clusterLossOf(
    movePlayed: String,
    analysis: EngineAnalysis?,
): Double? =
    analysis
        ?.moveEvaluations
        ?.firstOrNull { it.move == movePlayed }
        ?.evalLossFromBest
        ?.takeIf { EvaluationLossPolicy.classify(it) != EvaluationLossSeverity.UNEVALUATED }

private fun toWeaknessResponse(
    profile: CommunityWeaknessProfile,
    clusterType: ClusterType,
    representativeFen: String,
    playablePositionCount: Int,
): RecurringWeaknessResponse =
    RecurringWeaknessResponse(
        clusterId = profile.clusterId,
        clusterType = clusterType,
        representativeFen = representativeFen,
        memberPositionCount = profile.memberPositionCount,
        totalOccurrences = profile.totalOccurrences,
        distinctGamesCount = profile.distinctGamesCount,
        mistakeCount = profile.mistakeCount,
        rates = profile.rates,
        evaluatedOccurrences = profile.evaluatedOccurrences,
        unevaluatedOccurrences = profile.unevaluatedOccurrences,
        evalLossDistribution = profile.evalLossDistribution.mapKeys { it.key.name },
        evalLossPercentages = profile.evalLossPercentages?.mapKeys { it.key.name },
        meanMistakeLoss = profile.meanMistakeLoss,
        criticality = profile.criticality,
        timeControlDecisionStats = profile.timeControlDecisionStats,
        playablePositionCount = playablePositionCount,
        results = profile.results,
        formatBreakdown = profile.formatBreakdown,
    )

private fun paginatePositions(
    items: List<ClusterMemberPositionDto>,
    page: Int,
    size: Int,
): ClusterMemberPositionsResponse {
    val totalElements = items.size.toLong()
    val totalPages = if (size == 0) 0 else ((totalElements + size - 1) / size).toInt()
    val fromIndex = (page * size).coerceAtMost(items.size)
    val toIndex = ((page + 1) * size).coerceAtMost(items.size)
    val pagedPositions = if (fromIndex < toIndex) items.subList(fromIndex, toIndex) else emptyList()

    return ClusterMemberPositionsResponse(
        page = page,
        size = size,
        totalElements = totalElements,
        totalPages = totalPages,
        hasNext = toIndex < items.size,
        positions = pagedPositions,
    )
}

/** The cluster belongs to a snapshot a rebuild has replaced; mapped to 404 `CLUSTER_SUPERSEDED`. */
class ClusterSupersededException(
    clusterId: UUID,
) : RuntimeException("Cluster $clusterId was replaced by a rebuild")
