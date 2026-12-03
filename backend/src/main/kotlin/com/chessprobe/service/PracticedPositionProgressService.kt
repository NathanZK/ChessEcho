package com.chessprobe.service

import com.chessprobe.domain.EngineAnalysis
import com.chessprobe.domain.EvaluationLossSeverity
import com.chessprobe.dto.PracticedPositionProgress
import com.chessprobe.dto.PracticedPositionsResponse
import com.chessprobe.repository.EngineAnalysisRepository
import com.chessprobe.repository.PositionOccurrenceRepository
import com.chessprobe.repository.PositionRepository
import com.chessprobe.repository.ProgressOccurrenceRow
import com.chessprobe.repository.PuzzleSchedulingEventRepository
import com.chessprobe.repository.SolvedPuzzle
import com.chessprobe.service.auth.AuthenticatedPrincipal
import org.springframework.stereotype.Service
import org.springframework.transaction.annotation.Transactional
import java.util.UUID

/** Lists every exact position a user has practised, with the same figures [ProgressService] reports for each. */
@Service
class PracticedPositionProgressService(
    private val accountOwnershipService: AccountOwnershipService,
    private val progressService: ProgressService,
    private val positionRepository: PositionRepository,
    private val occurrenceRepository: PositionOccurrenceRepository,
    private val eventRepository: PuzzleSchedulingEventRepository,
    private val analysisRepository: EngineAnalysisRepository,
) {
    /**
     * Page [page] (zero-based) of [size] practised (position, colour) pairs, largest absolute change first, null change
     * last, then by position id and colour. Every pair is computed before paging; the query count does not depend on
     * how many there are.
     *
     * @throws AccountNotFoundException when the account does not exist or [principal] is not connected to it.
     * @throws IllegalArgumentException for a negative [page] or a [size] outside 1..100.
     */
    @Transactional(readOnly = true)
    fun list(
        accountId: UUID,
        principal: AuthenticatedPrincipal,
        page: Int,
        size: Int,
    ): PracticedPositionsResponse {
        require(page >= 0) { "page must not be negative" }
        require(size in 1..MAX_PAGE_SIZE) { "size must be between 1 and $MAX_PAGE_SIZE" }
        val account = accountOwnershipService.requireConnectedAccountForProgress(accountId, principal)
        val solved =
            eventRepository
                .findSolved(principal.appUserId, account.id)
                .groupBy { it.positionId to it.playerColor }
        val rows = if (solved.isEmpty()) emptyList() else rows(account.id, solved)
        val from = (page.toLong() * size).coerceAtMost(rows.size.toLong()).toInt()
        val to = (from + size).coerceAtMost(rows.size)

        return PracticedPositionsResponse(
            page = page,
            size = size,
            totalElements = rows.size.toLong(),
            totalPages = (rows.size + size - 1) / size,
            hasNext = to < rows.size,
            positions = rows.subList(from, to),
        )
    }

    private fun rows(
        accountId: UUID,
        solved: Map<Pair<UUID, String>, List<SolvedPuzzle>>,
    ): List<PracticedPositionProgress> {
        val positionIds = solved.keys.map { it.first }.toSet()
        // Positions first, so each analysis resolves its position from the persistence context.
        val fens = positionRepository.findAllById(positionIds).associate { it.id to it.fen }
        val analyses = analysisRepository.findByPositionIdInWithMoveEvaluations(positionIds).associateBy { it.position.id }
        val occurrences =
            occurrenceRepository
                .findProgressRows(accountId, positionIds)
                .groupBy { it.positionId to it.playerColor }

        return solved
            .map { (key, solves) ->
                val (positionId, color) = key
                row(positionId, color, fens.getValue(positionId), occurrences[key].orEmpty(), analyses[positionId], solves)
            }.sortedWith(ORDER)
    }

    private fun row(
        positionId: UUID,
        color: String,
        fen: String,
        occurrences: List<ProgressOccurrenceRow>,
        analysis: EngineAnalysis?,
        solves: List<SolvedPuzzle>,
    ): PracticedPositionProgress {
        val evaluations = analysis?.moveEvaluations?.associateBy { it.move }.orEmpty()
        val encounters =
            occurrences.map {
                ProgressEncounter(
                    gameId = it.gameId,
                    playedAt = it.playedAt,
                    evalLoss =
                        evaluations[it.movePlayed]?.weaknessEvaluationLoss(
                            analysis?.bestMoveEvalCp,
                            analysis?.bestMoveEvalMate,
                        ),
                    // The list reports no win rate.
                    won = false,
                )
            }
        val band =
            headlineBandOf(encounters.filter { it.playedAt != null }.map { EvaluationLossPolicy.classify(it.evalLoss) })
        val checkpoints = solves.map { ProgressCheckpoint(it.id, it.occurredAt) }.sortedWith(ProgressCheckpoint.OLDEST_FIRST)
        val timeline = progressService.timeline(encounters, checkpoints, lowerBound(band))

        return PracticedPositionProgress(
            positionId = positionId,
            playerColor = color,
            fen = fen,
            headlineBand = band,
            rateBefore = timeline.baseline?.mistakeRate,
            rateNow = timeline.latest?.mistakeRate,
            change = timeline.mistakeRateChange,
            trend = progressTrend(timeline.mistakeRateChange, timeline.baselineGames, timeline.latestGames),
            gamesBefore = timeline.baselineGames,
            gamesAfter = timeline.latestGames,
            undatedExcluded = timeline.excludedUndatedEncounters,
        )
    }

    private fun lowerBound(band: EvaluationLossSeverity): Double =
        when (band) {
            EvaluationLossSeverity.BLUNDER -> EvaluationLossPolicy.THRESHOLD_BLUNDER
            EvaluationLossSeverity.MISTAKE -> EvaluationLossPolicy.THRESHOLD_MISTAKE
            EvaluationLossSeverity.INACCURACY,
            EvaluationLossSeverity.NO_CONCERN,
            EvaluationLossSeverity.UNEVALUATED,
            -> EvaluationLossPolicy.THRESHOLD_INACCURACY
        }

    private companion object {
        const val MAX_PAGE_SIZE = 100

        val ORDER: Comparator<PracticedPositionProgress> =
            compareBy<PracticedPositionProgress, Long?>(nullsLast(reverseOrder())) { changeMagnitude(it.change) }
                .thenBy { it.positionId.toString() }
                .thenBy { it.playerColor }
    }
}
