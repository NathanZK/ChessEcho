package com.chessprobe.service.weakness

import com.chessprobe.domain.ChessAccount
import com.chessprobe.domain.DecisionSeverity
import com.chessprobe.domain.EngineAnalysis
import com.chessprobe.domain.EvaluationLossSeverity
import com.chessprobe.domain.Platform
import com.chessprobe.domain.PlayerColor
import com.chessprobe.domain.PositionOccurrence
import com.chessprobe.domain.TimeControl
import com.chessprobe.domain.clustering.ClusterType
import com.chessprobe.dto.MoveBreakdown
import com.chessprobe.dto.PuzzleResponse
import com.chessprobe.dto.PuzzleTag
import com.chessprobe.dto.PuzzleWeakness
import com.chessprobe.repository.PuzzleSchedulingEventRepository
import com.chessprobe.service.AccountOwnershipService
import com.chessprobe.service.AdaptivePuzzleSchedulingPolicy
import com.chessprobe.service.Candidate
import com.chessprobe.service.DecisionTimingPolicy
import com.chessprobe.service.EvaluationLossPolicy
import com.chessprobe.service.ObjectiveWeaknessAnalyzer
import com.chessprobe.service.SchedulingEvent
import com.chessprobe.service.auth.AuthenticatedPrincipal
import com.chessprobe.service.clustering.meanErrorLoss
import org.springframework.stereotype.Service
import org.springframework.transaction.annotation.Isolation
import org.springframework.transaction.annotation.Transactional
import java.time.Instant
import java.util.UUID
import kotlin.math.roundToLong

/** Whose puzzles are asked for: an [accountId], else a guest's [platform] and [username]. */
data class PuzzleAccount(
    val platform: Platform,
    val username: String,
    val accountId: UUID?,
)

/**
 * The filters of one puzzle queue; all of them must hold. `null`, empty and zero select everything.
 *
 * @property clusterId only this cluster's puzzles.
 * @property clusterType only weaknesses of this type.
 * @property tags only puzzles carrying every one of these.
 * @property timeControl only positions reached at least once in this speed.
 * @property playerColor only positions the user played as this colour; `BOTH` selects both.
 * @property minMistakeCount only positions with at least this many mistakes.
 */
data class PuzzleFilter(
    val clusterId: UUID? = null,
    val clusterType: ClusterType? = null,
    val tags: Set<PuzzleTag> = emptySet(),
    val timeControl: TimeControl? = null,
    val playerColor: PlayerColor? = null,
    val minMistakeCount: Int = 0,
)

/**
 * Builds the practice queue from the member positions of the account's active clusters: the weaknesses and their
 * order are the recurring-weakness list's, and within one the user's practice history schedules the positions.
 */
@Service
class ClusterPuzzleService(
    private val queryService: RecurringWeaknessQueryService,
    private val accountOwnershipService: AccountOwnershipService,
    private val eventRepository: PuzzleSchedulingEventRepository,
    private val schedulingPolicy: AdaptivePuzzleSchedulingPolicy,
    private val decisionTimingPolicy: DecisionTimingPolicy,
) {
    private val analyzer = ObjectiveWeaknessAnalyzer()

    /**
     * The whole queue that [filter] selects, in practice order. A signed-in [principal]'s scheduling events up to
     * [startedAt] order each weakness's puzzles, so the same [startedAt] gives the same order while they practise;
     * guests get the most costly positions first. Reads one database snapshot and issues a fixed number of queries
     * whatever the number of clusters.
     *
     * Account resolution and its errors: any existing account by id for a signed-in user, by username for a guest.
     *
     * @throws ClusterSupersededException when [PuzzleFilter.clusterId] was replaced by a rebuild.
     * @throws org.springframework.web.server.ResponseStatusException 404 when it is not a cluster of the account.
     */
    @Transactional(readOnly = true, isolation = Isolation.REPEATABLE_READ)
    fun queue(
        selector: PuzzleAccount,
        filter: PuzzleFilter,
        principal: AuthenticatedPrincipal?,
        startedAt: Instant,
    ): List<PuzzleResponse> {
        val account =
            selector.accountId?.let { accountOwnershipService.resolveSharedAccount(it, principal) }
                ?: accountOwnershipService.resolvePrivateRead(selector.platform, selector.username, principal)
        filter.clusterId?.let { queryService.requireActiveCluster(it, account) }

        val ranked = queryService.loadRanked(account)
        // Numbered before filtering, so a rank means the same here as in the Weakness Library.
        val ranks =
            ranked.clusters
                .groupBy { it.weakness.clusterType }
                .values
                .flatMap { sameType -> sameType.mapIndexed { index, it -> it.weakness.clusterId to index + 1 } }
                .toMap()
        val weaknesses =
            ranked.clusters
                .filter { filter.clusterId == null || it.weakness.clusterId == filter.clusterId }
                .filter { filter.clusterType == null || it.weakness.clusterType == filter.clusterType }
                .map { cluster -> cluster to puzzlesOf(cluster, ranked.analyses, account).filter { it.matches(filter) } }
        val history = history(principal, account, weaknesses.flatMap { (_, drafts) -> drafts.map { it.positionId } }, startedAt)

        return weaknesses.flatMap { (cluster, drafts) ->
            val byPosition = drafts.associateBy { it.positionId }
            val candidates = drafts.map { Candidate(it.positionId, it.priority, history[it.positionId to it.playerColor].orEmpty()) }
            schedulingPolicy.order(candidates, startedAt).mapIndexed { index, candidate ->
                byPosition.getValue(candidate.positionId).toResponse(
                    PuzzleWeakness(
                        clusterId = cluster.weakness.clusterId,
                        clusterType = cluster.weakness.clusterType,
                        rank = ranks.getValue(cluster.weakness.clusterId),
                        criticality = cluster.weakness.criticality,
                        puzzleCount = drafts.size,
                        indexInWeakness = index + 1,
                    ),
                )
            }
        }
    }

    /** One draft per member position the engine has a best move for. */
    private fun puzzlesOf(
        cluster: RankedCluster,
        analyses: Map<UUID, EngineAnalysis>,
        account: ChessAccount,
    ): List<Draft> =
        cluster.occurrences
            .groupBy { it.position.id }
            .mapNotNull { (positionId, occurrences) ->
                val analysis = analyses[positionId]?.takeUnless { it.bestMove.isNullOrBlank() } ?: return@mapNotNull null
                draft(occurrences, analysis, account.platform)
            }

    /** [occurrences] are one position's, newest first. */
    private fun draft(
        occurrences: List<PositionOccurrence>,
        analysis: EngineAnalysis,
        platform: String,
    ): Draft {
        val evaluated = occurrences.mapNotNull { occurrence -> clusterLossOf(occurrence.movePlayed, analysis)?.let { occurrence to it } }
        val errors = evaluated.filter { (_, loss) -> loss >= EvaluationLossPolicy.THRESHOLD_INACCURACY }
        val position = occurrences.first().position
        return Draft(
            positionId = position.id,
            fen = position.fen,
            playerColor = occurrences.first().playerColor,
            analysis = analysis,
            timesReached = occurrences.size,
            speeds = occurrences.mapNotNullTo(mutableSetOf()) { TimeControl.fromExternal(it.game.timeControl) },
            tags = tags(evaluated),
            mistakeCount = errors.size,
            priority = meanErrorLoss(errors.map { it.second }) ?: 0.0,
            movesPlayed = movesPlayed(errors),
            errorMoves = errors.mapTo(mutableSetOf()) { it.first.movePlayed },
            gameUrls =
                errors
                    .map { (it, _) -> analyzer.gameUrl(platform, it.game.platformGameId, it.plyNumber, it.game.timeControl) }
                    .distinct()
                    .take(MAX_GAME_URLS),
        )
    }

    private fun tags(evaluated: List<Pair<PositionOccurrence, Double>>): List<PuzzleTag> =
        listOfNotNull(
            PuzzleTag.LOSS.takeIf { evaluated.any { EvaluationLossPolicy.classify(it.second) == EvaluationLossSeverity.BLUNDER } },
            PuzzleTag.DECISION_TIME.takeIf { evaluated.any { isLongThink(it.first) } },
        )

    private fun isLongThink(occurrence: PositionOccurrence): Boolean {
        val timeMs = occurrence.decisionTimeMs ?: return false
        return decisionTimingPolicy.classify(TimeControl.fromExternal(occurrence.game.timeControl), timeMs) in LONG_THINK
    }

    private fun movesPlayed(errors: List<Pair<PositionOccurrence, Double>>): List<MoveBreakdown> =
        errors
            .groupBy({ it.first.movePlayed }, { it.second })
            .map { (move, losses) -> MoveBreakdown(move = move, timesPlayed = losses.size, averageLoss = losses.average()) }
            .sortedWith(compareByDescending<MoveBreakdown> { it.timesPlayed }.thenByDescending { it.averageLoss }.thenBy { it.move })
            .take(MAX_MOVES_PLAYED)

    private fun history(
        principal: AuthenticatedPrincipal?,
        account: ChessAccount,
        positionIds: List<UUID>,
        startedAt: Instant,
    ): Map<Pair<UUID, String>, List<SchedulingEvent>> {
        if (principal == null || positionIds.isEmpty()) return emptyMap()
        return eventRepository
            .findHistory(principal.appUserId, account.id, positionIds.toSet(), PlayerColor.BOTH.name)
            .filter { it.occurredAt <= startedAt }
            .groupBy({ it.position.id to it.playerColor }, { SchedulingEvent(it.eventType, it.occurredAt, it.sourceOccurrence?.id) })
    }

    private class Draft(
        val positionId: UUID,
        val fen: String,
        val playerColor: String,
        val analysis: EngineAnalysis,
        val timesReached: Int,
        val speeds: Set<TimeControl>,
        val tags: List<PuzzleTag>,
        val mistakeCount: Int,
        val priority: Double,
        val movesPlayed: List<MoveBreakdown>,
        val errorMoves: Set<String>,
        val gameUrls: List<String>,
    ) {
        fun matches(filter: PuzzleFilter): Boolean =
            tags.containsAll(filter.tags) &&
                (filter.timeControl == null || filter.timeControl in speeds) &&
                (filter.playerColor == null || filter.playerColor == PlayerColor.BOTH || filter.playerColor.name == playerColor) &&
                mistakeCount >= filter.minMistakeCount

        fun toResponse(weakness: PuzzleWeakness) =
            PuzzleResponse(
                puzzleId = positionId,
                fen = fen,
                playerColor = playerColor,
                targetMove = requireNotNull(analysis.bestMove),
                // A move the user lost with is the "your game's move" miss, even inside the acceptable bound.
                acceptableMoves = acceptableMoves(analysis).orEmpty().filter { it.move !in errorMoves },
                movesPlayed = movesPlayed,
                priority = priority,
                timesReached = timesReached,
                mistakeCount = mistakeCount,
                mistakeRate = (mistakeCount * BASIS_POINTS / timesReached).roundToLong() / PERCENT,
                evalCp = analysis.baselineEvalCp,
                gameUrls = gameUrls,
                weakness = weakness,
                tags = tags,
            )
    }

    /** Bounds of the lists a puzzle carries, and the think-time bands that tag it. */
    private companion object {
        const val MAX_MOVES_PLAYED = 3
        const val MAX_GAME_URLS = 10
        const val BASIS_POINTS = 10_000.0
        const val PERCENT = 100.0
        val LONG_THINK = setOf(DecisionSeverity.SIGNIFICANT, DecisionSeverity.CRITICAL)
    }
}
