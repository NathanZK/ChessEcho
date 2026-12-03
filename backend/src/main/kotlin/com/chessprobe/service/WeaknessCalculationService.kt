package com.chessprobe.service

import com.chessprobe.domain.ChessAccount
import com.chessprobe.domain.Platform
import com.chessprobe.domain.PlayerColor
import com.chessprobe.domain.PositionOccurrence
import com.chessprobe.dto.PracticalEvidenceCohort
import com.chessprobe.dto.PracticalEvidenceResponse
import com.chessprobe.dto.PracticalEvidenceScopeType
import com.chessprobe.dto.TimeControlStats
import com.chessprobe.dto.WeaknessResponse
import com.chessprobe.repository.ChessAccountRepository
import com.chessprobe.repository.EngineAnalysisRepository
import com.chessprobe.repository.PositionOccurrenceRepository
import com.chessprobe.repository.PuzzleSchedulingEventRepository
import com.chessprobe.repository.WeaknessAggregation
import com.chessprobe.service.auth.AuthenticatedPrincipal
import org.slf4j.LoggerFactory
import org.springframework.stereotype.Service
import org.springframework.transaction.annotation.Transactional
import org.springframework.web.context.request.RequestContextHolder
import java.time.Instant
import java.util.UUID
import kotlin.math.roundToLong

/** Order of a weakness list. */
enum class WeaknessOrder {
    /** The training order: the signed-in user's adaptive puzzle schedule, else recommendation priority. */
    PRACTICE,

    /** Highest average loss first, then most often reached, position id and colour; ignores practice history. */
    COST,
}

/**
 * Finds the positions an account repeatedly mishandles, attaches engine and game-result evidence, and orders them
 * by [WeaknessOrder].
 */
@Service
class WeaknessCalculationService(
    private val chessAccountRepository: ChessAccountRepository,
    private val positionOccurrenceRepository: PositionOccurrenceRepository,
    private val engineAnalysisRepository: EngineAnalysisRepository,
    private val practicalEvidenceService: PracticalEvidenceService,
    private val weaknessPriorityPolicy: WeaknessPriorityPolicy,
    private val accountOwnershipService: AccountOwnershipService,
    private val puzzleSchedulingEventRepository: PuzzleSchedulingEventRepository,
    private val adaptivePuzzleSchedulingPolicy: AdaptivePuzzleSchedulingPolicy,
) {
    private val log = LoggerFactory.getLogger(javaClass)
    private val objectiveWeaknessAnalyzer: ObjectiveWeaknessAnalyzer = ObjectiveWeaknessAnalyzer()

    /** Default thresholds that decide which positions qualify as weaknesses when the caller supplies none. */
    companion object {
        /** Default eval loss, in pawns, at or above which a played move counts as a mistake. */
        const val DEFAULT_MIN_EVAL_LOSS = 0.8

        /** Default minimum number of times the account must have reached a position for it to qualify. */
        const val DEFAULT_MIN_TIMES_REACHED = 5

        /** Default minimum number of mistakes (see [DEFAULT_MIN_EVAL_LOSS]) at a position for it to qualify. */
        const val DEFAULT_MIN_MISTAKE_COUNT = 3

        private const val LOSS_COMPARISON_SCALE = 1e9
    }

    /**
     * Returns the account's weaknesses as [playerColor]: positions reached at least [minTimesReached] times with at
     * least [minMistakeCount] moves losing [minEvalLoss] pawns or more, and that have an engine analysis. Empty when
     * nothing qualifies. With a [filter], the minimums, every statistic and the order cover only the occurrences it
     * matches.
     *
     * The account is [accountId] when given (shared read); otherwise [platform]/[username] is looked up (inside a
     * request or with a [principal] this is the guest-only path, so a signed-in caller must pass [accountId]). The
     * result is ordered by [order].
     *
     * @throws IllegalArgumentException when [minEvalLoss] is negative.
     * @throws AccountSelectionRequiredException when a signed-in caller omits [accountId].
     * @throws AccountNotFoundException when the selected or looked-up account does not exist.
     * @throws NoSuchElementException when, outside a web request and without a principal, no account matches.
     */
    @Transactional(readOnly = true)
    fun getWeaknesses(
        platform: Platform,
        username: String,
        playerColor: PlayerColor,
        minEvalLoss: Double = DEFAULT_MIN_EVAL_LOSS,
        minMistakeCount: Int = DEFAULT_MIN_MISTAKE_COUNT,
        minTimesReached: Int = DEFAULT_MIN_TIMES_REACHED,
        principal: AuthenticatedPrincipal? = null,
        accountId: UUID? = null,
        filter: OccurrenceFilter = OccurrenceFilter(),
        order: WeaknessOrder = WeaknessOrder.PRACTICE,
    ): List<WeaknessResponse> {
        val startTime = System.currentTimeMillis()
        require(minEvalLoss >= 0.0) { "minEvalLoss must be non-negative" }

        val account = resolveAccount(platform, username, playerColor, minEvalLoss, principal, accountId)
        val color = playerColor.name
        val aggregations =
            positionOccurrenceRepository.findWeaknessAggregations(
                chessAccountId = account.id,
                playerColor = color,
                minEvalLoss = minEvalLoss,
                minTimesReached = minTimesReached,
                minMistakeCount = minMistakeCount.toLong(),
            )

        if (aggregations.isEmpty()) {
            logCompletion(
                startTime = startTime,
                accountId = account.id.toString(),
                platform = platform,
                playerColor = playerColor,
                minEvalLoss = minEvalLoss,
                minTimesReached = minTimesReached,
                minMistakeCount = minMistakeCount,
                candidateAggregations = 0,
                candidateOccurrences = 0,
                qualifyingPositions = 0,
                result = emptyList(),
            )
            return emptyList()
        }

        val positionIds = aggregations.map { it.positionId }.toSet()
        val occurrences = findOccurrences(account.id, color, positionIds, filter)
        val counted = recount(aggregations, occurrences, filter, minTimesReached)
        val drafts = buildDrafts(counted, occurrences, positionIds, minEvalLoss, minMistakeCount, platform, account)
        val baselineResult = enrichDraftsWithPracticalEvidence(drafts, occurrences, account)
        val result =
            when (order) {
                WeaknessOrder.PRACTICE -> sortWeaknesses(baselineResult, principal, account, positionIds, color, Instant.now())
                WeaknessOrder.COST -> sortByCost(baselineResult)
            }

        logCompletion(
            startTime = startTime,
            accountId = account.id.toString(),
            platform = platform,
            playerColor = playerColor,
            minEvalLoss = minEvalLoss,
            minTimesReached = minTimesReached,
            minMistakeCount = minMistakeCount,
            candidateAggregations = aggregations.size,
            candidateOccurrences = occurrences.size,
            qualifyingPositions = aggregations.size,
            result = result,
        )
        return result
    }

    private fun resolveAccount(
        platform: Platform,
        username: String,
        playerColor: PlayerColor,
        minEvalLoss: Double,
        principal: AuthenticatedPrincipal?,
        accountId: UUID?,
    ): ChessAccount {
        val requestAttributes = RequestContextHolder.getRequestAttributes()
        return if (accountId != null) {
            accountOwnershipService.resolveSharedAccount(accountId, principal)
        } else if (requestAttributes != null || principal != null) {
            accountOwnershipService.resolvePrivateRead(platform, username, principal)
        } else {
            chessAccountRepository.findByPlatformAndUsernameIgnoreCase(platform.name, username)
                ?: run {
                    log.info(
                        "Weakness calculation failed: account not found for platform={} playerColor={} minEvalLoss={}",
                        platform,
                        playerColor,
                        minEvalLoss,
                    )
                    throw NoSuchElementException("Chess account not found")
                }
        }
    }

    private fun findOccurrences(
        accountId: UUID,
        color: String,
        positionIds: Set<UUID>,
        filter: OccurrenceFilter,
    ): List<PositionOccurrence> =
        positionOccurrenceRepository
            .findByChessAccountIdAndPlayerColorOrBothAndPositionIdIn(accountId, color, positionIds)
            .filter { objectiveWeaknessAnalyzer.matches(filter, it) }

    // The query counts every occurrence, so only a filtered request recounts over the ones that matched.
    private fun recount(
        aggregations: List<WeaknessAggregation>,
        occurrences: List<PositionOccurrence>,
        filter: OccurrenceFilter,
        minTimesReached: Int,
    ): List<WeaknessAggregation> {
        if (filter == OccurrenceFilter()) return aggregations
        val reached = occurrences.groupingBy { ScopedPositionKey(it.position.id, it.playerColor) }.eachCount()
        return aggregations
            .map { it.copy(timesReached = reached[ScopedPositionKey(it.positionId, it.playerColor)] ?: 0) }
            .filter { it.timesReached >= minTimesReached }
    }

    // Rounded so that the order in which losses were summed cannot separate two equal averages.
    private fun sortByCost(weaknesses: List<WeaknessResponse>): List<WeaknessResponse> =
        weaknesses.sortedWith(
            compareByDescending<WeaknessResponse> { (it.averageLoss * LOSS_COMPARISON_SCALE).roundToLong() }
                .thenByDescending { it.timesReached }
                .thenBy { it.positionId.toString() }
                .thenBy { it.playerColor },
        )

    private fun buildDrafts(
        aggregations: List<WeaknessAggregation>,
        occurrences: List<PositionOccurrence>,
        positionIds: Set<UUID>,
        minEvalLoss: Double,
        minMistakeCount: Int,
        platform: Platform,
        account: ChessAccount,
    ): List<ObjectiveWeaknessDraft> {
        val groupedOccurrences =
            occurrences.groupBy {
                ScopedPositionKey(it.position.id, it.playerColor)
            }
        val groupedAnalyses =
            engineAnalysisRepository
                .findByPositionIdInWithMoveEvaluations(positionIds)
                .associateBy { it.position.id }

        val drafts = mutableListOf<ObjectiveWeaknessDraft>()
        for (aggregation in aggregations) {
            val scopedKey = ScopedPositionKey(aggregation.positionId, aggregation.playerColor)
            val scopedOccurrences = groupedOccurrences[scopedKey] ?: continue
            val analysis = groupedAnalyses[aggregation.positionId] ?: continue
            val draft =
                objectiveWeaknessAnalyzer.buildDraft(
                    aggregation = aggregation,
                    scopedOccurrences = scopedOccurrences,
                    analysis = analysis,
                    minEvalLoss = minEvalLoss,
                    minMistakeCount = minMistakeCount,
                    platform = platform,
                    account = account,
                ) ?: continue
            drafts.add(draft)
        }
        return drafts
    }

    private fun enrichDraftsWithPracticalEvidence(
        drafts: List<ObjectiveWeaknessDraft>,
        occurrences: List<PositionOccurrence>,
        account: ChessAccount,
    ): List<WeaknessResponse> {
        val scopes =
            buildSet {
                drafts.forEach { draft ->
                    add(draft.positionScope(account.id))
                    draft.movesPlayed.forEach { move ->
                        add(draft.decisionScope(account.id, move.move))
                    }
                }
            }
        val evidenceByScope =
            if (scopes.isEmpty()) {
                emptyMap()
            } else {
                practicalEvidenceService.summarize(
                    chessAccountId = account.id,
                    accountUsername = account.username,
                    occurrences = occurrences,
                    scopes = scopes,
                    asOf = Instant.now(),
                )
            }

        val occurrencesByScopedKey =
            occurrences.groupBy {
                ScopedPositionKey(it.position.id, it.playerColor)
            }

        return drafts.map { draft ->
            val scopedOccurrences =
                occurrencesByScopedKey[ScopedPositionKey(draft.positionId, draft.playerColor)].orEmpty()
            val timeControlSummaries =
                practicalEvidenceService.summarizeByTimeControl(
                    chessAccountId = account.id,
                    accountUsername = account.username,
                    occurrences = scopedOccurrences,
                    playerColor = draft.playerColor,
                    asOf = Instant.now(),
                    positionId = draft.positionId,
                )
            enrichSingleDraft(draft, account.id, evidenceByScope, timeControlSummaries)
        }
    }

    private fun enrichSingleDraft(
        draft: ObjectiveWeaknessDraft,
        accountId: UUID,
        evidenceByScope: Map<PracticalEvidenceScope, PracticalEvidenceSummary>,
        timeControlSummaries: Map<String, TimeControlPracticalTally> = emptyMap(),
    ): WeaknessResponse {
        val positionScope = draft.positionScope(accountId)
        val positionSummary = evidenceByScope[positionScope]
        val priorityDecision =
            weaknessPriorityPolicy.evaluate(
                ObjectiveEvidenceState.INACCURATE,
                draft.priority,
                positionSummary,
            )
        val positionEvidence =
            practicalEvidenceResponse(
                positionSummary ?: emptySummary(positionScope),
                priorityDecision,
            )
        val movesPlayed =
            draft.movesPlayed.map { move ->
                val decisionScope = draft.decisionScope(accountId, move.move)
                val decisionSummary = evidenceByScope[decisionScope]
                val decisionAssessment =
                    if (decisionSummary == null) {
                        missingDecisionAssessment(priorityDecision)
                    } else {
                        weaknessPriorityPolicy.assess(decisionSummary)
                    }
                move.copy(
                    practicalEvidence =
                        practicalEvidenceResponse(
                            decisionSummary ?: emptySummary(decisionScope),
                            decisionAssessment,
                            rankingApplied = false,
                        ),
                )
            }

        val enrichedTimeControlStats = buildEnrichedTimeControlStats(draft.timeControlStats, timeControlSummaries)

        return WeaknessResponse(
            positionId = draft.positionId,
            fen = draft.fen,
            timesReached = draft.timesReached,
            mistakeCount = draft.mistakeCount,
            mistakeRate = draft.mistakeRate,
            averageLoss = draft.averageLoss,
            priority = draft.priority,
            bestMove = draft.bestMove,
            acceptableMoves = draft.acceptableMoves,
            movesPlayed = movesPlayed,
            gameUrls = draft.gameUrls,
            openingContext = draft.openingContext,
            evalCp = draft.evalCp,
            lastSeenAt = draft.lastSeenAt,
            headlineBand = draft.headlineBand,
            playerColor = draft.playerColor,
            recommendationPriority = priorityDecision.recommendationPriority,
            objectiveEvidenceState = ObjectiveEvidenceState.INACCURATE,
            evidenceCombination = priorityDecision.evidenceCombination,
            practicalEvidence = positionEvidence,
            timeControlStats = enrichedTimeControlStats,
            phaseStats = draft.phaseStats,
        )
    }

    private fun buildEnrichedTimeControlStats(
        existingStats: Map<String, TimeControlStats>?,
        timeControlSummaries: Map<String, TimeControlPracticalTally>,
    ): Map<String, TimeControlStats>? {
        if (existingStats == null && timeControlSummaries.isEmpty()) {
            return null
        }
        val stats = existingStats.orEmpty().toMutableMap()
        for ((tc, tcSummary) in timeControlSummaries) {
            val existing = stats[tc]
            stats[tc] =
                (
                    existing ?: TimeControlStats(
                        timesReached = tcSummary.eligibleGames,
                        mistakeCount = 0,
                        mistakeRate = 0.0,
                        averageLoss = 0.0,
                    )
                ).copy(
                    eligibleGames = tcSummary.eligibleGames,
                    wins = tcSummary.wins,
                    draws = tcSummary.draws,
                    losses = tcSummary.losses,
                    scoreRate = tcSummary.scoreRate,
                )
        }
        return stats.takeIf { it.isNotEmpty() }
    }

    private fun sortWeaknesses(
        baselineResult: List<WeaknessResponse>,
        principal: AuthenticatedPrincipal?,
        account: ChessAccount,
        positionIds: Set<UUID>,
        color: String,
        now: Instant,
    ): List<WeaknessResponse> {
        if (principal == null) {
            return baselineResult.sortedWith(
                compareByDescending<WeaknessResponse> { it.recommendationPriority }
                    .thenByDescending { it.priority }
                    .thenBy { it.positionId.toString() }
                    .thenBy { it.playerColor },
            )
        }

        val schedulingHistory =
            puzzleSchedulingEventRepository
                .findHistory(principal.appUserId, account.id, positionIds, color)
                .groupBy { it.position.id to it.playerColor }

        return baselineResult
            .map { weakness ->
                val events =
                    schedulingHistory[weakness.positionId to weakness.playerColor]
                        .orEmpty()
                        .map { event ->
                            SchedulingEvent(
                                type = event.eventType,
                                occurredAt = event.occurredAt,
                                sourceOccurrenceId = event.sourceOccurrence?.id,
                            )
                        }
                weakness to
                    adaptivePuzzleSchedulingPolicy.schedule(
                        weakness.recommendationPriority,
                        weakness.positionId,
                        events,
                        now,
                    )
            }.sortedWith(
                compareByDescending<Pair<WeaknessResponse, Double>> { it.second }
                    .thenByDescending { it.first.recommendationPriority }
                    .thenByDescending { it.first.priority }
                    .thenBy { it.first.positionId.toString() }
                    .thenBy { it.first.playerColor },
            ).map { it.first }
    }

    private fun practicalEvidenceResponse(
        summary: PracticalEvidenceSummary,
        decision: WeaknessPriorityDecision,
        rankingApplied: Boolean = decision.rankingApplied,
    ): PracticalEvidenceResponse =
        PracticalEvidenceResponse(
            scope =
                if (summary.scope.decisionSan == null) {
                    PracticalEvidenceScopeType.POSITION
                } else {
                    PracticalEvidenceScopeType.DECISION
                },
            decisionSan = summary.scope.decisionSan,
            candidateGames = summary.candidateGames,
            eligibleGames = summary.eligibleGames,
            ineligibleGames = summary.ineligibleGames,
            excludedGames = summary.excludedGames,
            wins = summary.wins,
            draws = summary.draws,
            losses = summary.losses,
            sideCorroborationConflictGames = summary.sideCorroborationConflictGames,
            scoreRate = summary.scoreRate,
            comparatorMethod = decision.comparatorMethod,
            comparatorScoreRate = decision.comparatorScoreRate,
            confidenceMethod = decision.confidenceMethod,
            confidenceLowerBound = decision.confidenceLowerBound,
            confidenceUpperBound = decision.confidenceUpperBound,
            confidenceState = decision.confidenceState,
            practicalAssessment = decision.practicalAssessment,
            sampleFloor = decision.sampleFloor,
            meaningfulDifference = decision.meaningfulDifference,
            observationWindowDays = decision.observationWindowDays,
            cohort = PracticalEvidenceCohort.STANDARD_ALL_IMPORTED_TIME_CONTROLS,
            policyVersion = decision.policyVersion,
            configurationState = decision.configurationState,
            rankingApplied = rankingApplied,
        )

    private fun emptySummary(scope: PracticalEvidenceScope): PracticalEvidenceSummary =
        PracticalEvidenceSummary(
            scope = scope,
            candidateGames = 0,
            eligibleGames = 0,
            ineligibleGames = 0,
            excludedGames = 0,
            wins = 0,
            draws = 0,
            losses = 0,
            sideCorroborationConflictGames = 0,
            scoreRate = null,
        )

    private fun missingDecisionAssessment(positionDecision: WeaknessPriorityDecision): WeaknessPriorityDecision =
        positionDecision.copy(
            recommendationPriority = 0.0,
            confidenceState =
                if (positionDecision.configurationState == PracticalConfigurationState.CALIBRATED) {
                    PracticalConfidenceState.INSUFFICIENT
                } else {
                    PracticalConfidenceState.INCONCLUSIVE
                },
            confidenceLowerBound = null,
            confidenceUpperBound = null,
            practicalAssessment = null,
            evidenceCombination = null,
            rankingApplied = false,
        )

    private fun logCompletion(
        startTime: Long,
        accountId: String,
        platform: Platform,
        playerColor: PlayerColor,
        minEvalLoss: Double,
        minTimesReached: Int,
        minMistakeCount: Int,
        candidateAggregations: Int,
        candidateOccurrences: Int,
        qualifyingPositions: Int,
        result: List<WeaknessResponse>,
    ) {
        val evidence = result.map { it.practicalEvidence }
        val policyVersion =
            evidence.firstOrNull()?.policyVersion
                ?: weaknessPriorityPolicy.policyVersion
        log.info(
            "Weakness calculation pipeline: accountId={} platform={} playerColor={} minEvalLoss={} " +
                "minTimesReached={} minMistakeCount={} candidateAggregations={} candidateOccurrences={} " +
                "qualifyingPositions={} finalResultCount={} practicalEligibleGames={} practicalIneligibleGames={} " +
                "practicalExcludedGames={} sideCorroborationConflictGames={} rankingEligibleCandidates={} " +
                "rankingAppliedCandidates={} rankingEnabled={} policyVersion={} durationMs={}",
            accountId,
            platform,
            playerColor,
            minEvalLoss,
            minTimesReached,
            minMistakeCount,
            candidateAggregations,
            candidateOccurrences,
            qualifyingPositions,
            result.size,
            evidence.sumOf { it.eligibleGames },
            evidence.sumOf { it.ineligibleGames },
            evidence.sumOf { it.excludedGames },
            evidence.sumOf { it.sideCorroborationConflictGames },
            evidence.count {
                it.confidenceState == PracticalConfidenceState.RANKING_ELIGIBLE
            },
            evidence.count { it.rankingApplied },
            weaknessPriorityPolicy.rankingEnabled,
            policyVersion,
            System.currentTimeMillis() - startTime,
        )
    }

    private data class ScopedPositionKey(
        val positionId: UUID,
        val playerColor: String,
    )
}
