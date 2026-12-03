package com.chessprobe.service.weakness

import com.chessprobe.domain.ChessAccount
import com.chessprobe.domain.EvaluationLossSeverity
import com.chessprobe.domain.clustering.ClusterType
import com.chessprobe.domain.clustering.PositionClusterSnapshotStatus
import com.chessprobe.dto.ClusterProgressPoint
import com.chessprobe.dto.ClusterProgressResponse
import com.chessprobe.dto.ClusterProgressRow
import com.chessprobe.dto.ProgressIntervalState
import com.chessprobe.repository.EngineAnalysisRepository
import com.chessprobe.repository.PositionOccurrenceRepository
import com.chessprobe.repository.PositionRepository
import com.chessprobe.repository.PuzzleSchedulingEventRepository
import com.chessprobe.repository.SolvedPuzzle
import com.chessprobe.repository.clustering.PositionClusterAssignmentRepository
import com.chessprobe.repository.clustering.PositionClusterSnapshotRepository
import com.chessprobe.service.AccountOwnershipService
import com.chessprobe.service.EvaluationLossPolicy
import com.chessprobe.service.auth.AuthenticatedPrincipal
import com.chessprobe.service.changeMagnitude
import com.chessprobe.service.clustering.meanErrorLoss
import com.chessprobe.service.headlineBandOf
import com.chessprobe.service.progressTrend
import com.chessprobe.service.relativeChange
import org.springframework.http.HttpStatus
import org.springframework.stereotype.Service
import org.springframework.transaction.annotation.Isolation
import org.springframework.transaction.annotation.Transactional
import org.springframework.web.server.ResponseStatusException
import java.time.Instant
import java.util.UUID

/**
 * Derives, at read time, the practice progress of cluster weaknesses over the current members of the active
 * snapshots. Nothing is stored against a cluster id.
 */
@Service
class ClusterProgressService(
    private val accountOwnershipService: AccountOwnershipService,
    private val queryService: RecurringWeaknessQueryService,
    private val snapshotRepository: PositionClusterSnapshotRepository,
    private val assignmentRepository: PositionClusterAssignmentRepository,
    private val positionRepository: PositionRepository,
    private val occurrenceRepository: PositionOccurrenceRepository,
    private val eventRepository: PuzzleSchedulingEventRepository,
    private val analysisRepository: EngineAnalysisRepository,
) {
    /**
     * One row per cluster of the active snapshots with a solved member, largest absolute change first, null change
     * last, then by type and rank. A cluster the Weakness Library lists keeps its position there as its rank; unlisted
     * ones are numbered after them, per type, in the same cost order. Reads one database snapshot, so a rebuild
     * promoted mid-request cannot split the ranked list from the members.
     *
     * @throws com.chessprobe.service.AccountNotFoundException when the account is unknown or not connected.
     */
    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    fun list(
        accountId: UUID,
        principal: AuthenticatedPrincipal,
    ): List<ClusterProgressRow> {
        val account = accountOwnershipService.requireConnectedAccountForProgress(accountId, principal)
        val solved = eventRepository.findSolved(principal.appUserId, account.id)
        if (solved.isEmpty()) return emptyList()

        val clusters = clusters(account)
        val solvedPositions = solved.mapTo(mutableSetOf()) { it.positionId }
        val practised = clusters.filterValues { cluster -> cluster.positionIds.any { it in solvedPositions } }
        if (practised.isEmpty()) return emptyList()
        val occurrences = occurrences(account, clusters.values.flatMapTo(mutableSetOf()) { it.positionIds })
        val ranks = ranks(account, clusters, occurrences)

        return practised
            .map { (clusterId, cluster) ->
                row(clusterId, cluster.type, ranks.getValue(clusterId), timeline(cluster.positionIds, occurrences, solved))
            }.sortedWith(ORDER)
    }

    /**
     * The baseline and one point per solve on a member for [clusterId].
     *
     * @throws ResponseStatusException 404 when [clusterId] is not in the account's active snapshots.
     */
    @Transactional(readOnly = true)
    fun detail(
        clusterId: UUID,
        accountId: UUID,
        principal: AuthenticatedPrincipal,
    ): ClusterProgressResponse {
        val account = accountOwnershipService.requireConnectedAccountForProgress(accountId, principal)
        val positionIds =
            clusters(account)[clusterId]?.positionIds
                ?: throw ResponseStatusException(HttpStatus.NOT_FOUND, "Cluster $clusterId not found")
        val solved = eventRepository.findSolved(principal.appUserId, account.id)
        val timeline = timeline(positionIds, occurrences(account, positionIds), solved)
        val intervals = timeline.intervals

        return ClusterProgressResponse(
            clusterId = clusterId,
            baseline =
                timeline.baseline
                    .mapNotNull { it.playedAt }
                    .minOrNull()
                    ?.let { point(it, timeline.baseline) },
            points = intervals.mapIndexed { index, interval -> point(timeline.startedAt[index], interval) },
            currentIntervalState =
                when {
                    intervals.isEmpty() -> ProgressIntervalState.NO_CHECKPOINT
                    evaluated(intervals.last()).isEmpty() -> ProgressIntervalState.OPEN_AWAITING_EVIDENCE
                    else -> ProgressIntervalState.MEASURED_OPEN
                },
            undatedExcluded = timeline.undated,
        )
    }

    private fun row(
        clusterId: UUID,
        clusterType: ClusterType,
        rank: Int,
        timeline: Timeline,
    ): ClusterProgressRow {
        val evaluated = evaluated(timeline.all)
        val band = if (evaluated.isEmpty()) null else headlineBandOf(evaluated.map { it.severity })
        val before = evaluated(timeline.baseline)
        val latest =
            timeline.intervals
                .map(::evaluated)
                .lastOrNull { it.isNotEmpty() }
                .orEmpty()
        val rateBefore = rateAtLeast(before, band)
        val rateNow = rateAtLeast(latest, band)
        val change = relativeChange(rateBefore, rateNow)

        return ClusterProgressRow(
            clusterId = clusterId,
            clusterType = clusterType,
            rank = rank,
            headlineBand = band,
            rateBefore = rateBefore,
            rateNow = rateNow,
            change = change,
            trend = progressTrend(change, games(before), games(latest)),
            gamesBefore = games(before),
            gamesAfter = games(latest),
            evaluatedOccurrences = evaluated.size,
            unevaluatedOccurrences = timeline.all.size - evaluated.size,
            undatedExcluded = timeline.undated,
        )
    }

    private fun clusters(account: ChessAccount): Map<UUID, Cluster> {
        val types =
            snapshotRepository
                .findAllByAccountIdAndStatus(account.id, PositionClusterSnapshotStatus.ACTIVE)
                .associate { it.id to it.clusterType }
        if (types.isEmpty()) return emptyMap()
        return assignmentRepository
            .findClustered(types.keys)
            .groupBy { requireNotNull(it.clusterId) }
            .mapValues { (_, assigned) ->
                Cluster(types.getValue(assigned.first().id.snapshotId), assigned.mapTo(mutableSetOf()) { it.id.positionId })
            }
    }

    private fun ranks(
        account: ChessAccount,
        clusters: Map<UUID, Cluster>,
        occurrences: Map<UUID, List<Occurrence>>,
    ): Map<UUID, Int> {
        val listed = queryService.getRecurringWeaknesses(account).map { it.clusterId }
        val listedIds = listed.toSet()
        val unlisted =
            clusters.keys
                .filter { it !in listedIds }
                .map { id ->
                    val members = clusters.getValue(id).positionIds.flatMap { occurrences[it].orEmpty() }
                    Cost(id, meanErrorLoss(members.mapNotNull { it.evalLoss }), members.size)
                }.sortedWith(COST_ORDER)
                .map { it.clusterId }

        return (listed + unlisted)
            .groupBy { clusters.getValue(it).type }
            .values
            .flatMap { sameType -> sameType.mapIndexed { index, id -> id to index + 1 } }
            .toMap()
    }

    private fun occurrences(
        account: ChessAccount,
        positionIds: Set<UUID>,
    ): Map<UUID, List<Occurrence>> {
        if (positionIds.isEmpty()) return emptyMap()
        // Positions first, so each analysis resolves its position from the persistence context.
        positionRepository.findAllById(positionIds)
        val analyses = analysisRepository.findByPositionIdInWithMoveEvaluations(positionIds).associateBy { it.position.id }
        return occurrenceRepository
            .findProgressRows(account.id, positionIds)
            .map {
                val loss = clusterLossOf(it.movePlayed, analyses[it.positionId])
                Occurrence(
                    positionId = it.positionId,
                    playerColor = it.playerColor,
                    gameId = it.gameId,
                    playedAt = it.playedAt,
                    evalLoss = loss,
                    severity = EvaluationLossPolicy.classify(loss),
                )
            }.groupBy { it.positionId }
    }

    /** A solve counts for occurrences of its own colour; without one every dated occurrence stays in the baseline. */
    private fun timeline(
        positionIds: Set<UUID>,
        occurrences: Map<UUID, List<Occurrence>>,
        solved: List<SolvedPuzzle>,
    ): Timeline {
        val members = positionIds.flatMap { occurrences[it].orEmpty() }
        val colors = members.mapTo(mutableSetOf()) { it.playerColor }
        // `solved` is oldest first.
        val checkpoints = solved.filter { it.positionId in positionIds && it.playerColor in colors }
        val firstSolveByColor = checkpoints.groupBy { it.playerColor }.mapValues { it.value.first().occurredAt }

        val baseline = mutableListOf<Occurrence>()
        val intervals = checkpoints.map { mutableListOf<Occurrence>() }
        members.forEach { occurrence ->
            val playedAt = occurrence.playedAt ?: return@forEach
            val firstSolve = firstSolveByColor[occurrence.playerColor]
            if (firstSolve == null || playedAt.isBefore(firstSolve)) {
                baseline.add(occurrence)
            } else {
                intervals[checkpoints.indexOfLast { !it.occurredAt.isAfter(playedAt) }].add(occurrence)
            }
        }

        return Timeline(
            baseline = baseline,
            intervals = intervals,
            startedAt = checkpoints.map { it.occurredAt },
            undated = members.count { it.playedAt == null },
        )
    }

    private fun evaluated(occurrences: List<Occurrence>): List<Occurrence> =
        occurrences.filter { it.severity != EvaluationLossSeverity.UNEVALUATED }

    private fun games(occurrences: List<Occurrence>): Int = occurrences.distinctBy { it.gameId }.size

    private fun rateAtLeast(
        evaluated: List<Occurrence>,
        band: EvaluationLossSeverity?,
    ): Double? =
        if (band == null || evaluated.isEmpty()) {
            null
        } else {
            evaluated.count { it.severity >= band } * PERCENT / evaluated.size
        }

    private fun point(
        startedAt: Instant,
        occurrences: List<Occurrence>,
    ): ClusterProgressPoint {
        val evaluated = evaluated(occurrences)

        fun share(severity: EvaluationLossSeverity): Double? =
            if (evaluated.isEmpty()) null else evaluated.count { it.severity == severity } * PERCENT / evaluated.size

        return ClusterProgressPoint(
            startedAt = startedAt,
            inaccuracyRate = share(EvaluationLossSeverity.INACCURACY),
            mistakeRate = share(EvaluationLossSeverity.MISTAKE),
            blunderRate = share(EvaluationLossSeverity.BLUNDER),
            playedWellRate = share(EvaluationLossSeverity.NO_CONCERN),
            evaluatedOccurrences = evaluated.size,
            games = games(evaluated),
        )
    }

    private data class Occurrence(
        val positionId: UUID,
        val playerColor: String,
        val gameId: UUID,
        val playedAt: Instant?,
        val evalLoss: Double?,
        val severity: EvaluationLossSeverity,
    )

    private class Cluster(
        val type: ClusterType,
        val positionIds: Set<UUID>,
    )

    private class Cost(
        val clusterId: UUID,
        val meanMistakeLoss: Double?,
        val occurrences: Int,
    )

    private class Timeline(
        val baseline: List<Occurrence>,
        val intervals: List<List<Occurrence>>,
        val startedAt: List<Instant>,
        val undated: Int,
    ) {
        val all: List<Occurrence> = baseline + intervals.flatten()
    }

    private companion object {
        const val PERCENT = 100.0

        // The Weakness Library's cost order, for the clusters it does not list.
        val COST_ORDER: Comparator<Cost> =
            compareBy<Cost, Double?>(nullsLast(reverseOrder())) { it.meanMistakeLoss }
                .thenByDescending { it.occurrences }
                .thenBy { it.clusterId.toString() }

        val ORDER: Comparator<ClusterProgressRow> =
            compareBy<ClusterProgressRow, Long?>(nullsLast(reverseOrder())) { changeMagnitude(it.change) }
                .thenBy { it.clusterType }
                .thenBy { it.rank }
    }
}
