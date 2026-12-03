package com.chessprobe.service

import com.chessprobe.domain.PlayerColor
import com.chessprobe.domain.PositionOccurrence
import com.chessprobe.domain.PracticalOutcome
import com.chessprobe.domain.SchedulingEventType
import com.chessprobe.dto.ProgressBaseline
import com.chessprobe.dto.ProgressIntervalState
import com.chessprobe.dto.ProgressPoint
import com.chessprobe.dto.ProgressResponse
import com.chessprobe.repository.EngineAnalysisRepository
import com.chessprobe.repository.PositionOccurrenceRepository
import com.chessprobe.repository.PuzzleSchedulingEventRepository
import com.chessprobe.service.auth.AuthenticatedPrincipal
import org.springframework.stereotype.Service
import org.springframework.transaction.annotation.Transactional
import java.time.Instant
import java.util.UUID

/**
 * Measures whether a user is improving at one position by comparing mistake and win rates in games played
 * before their first solved puzzle on it (the baseline) with games played after each later solve.
 */
@Service
class ProgressService(
    private val accountOwnershipService: AccountOwnershipService,
    private val positionOccurrenceRepository: PositionOccurrenceRepository,
    private val puzzleSchedulingEventRepository: PuzzleSchedulingEventRepository,
    private val engineAnalysisRepository: EngineAnalysisRepository,
) {
    /**
     * Builds the progress timeline for [positionId] as [playerColor] in [accountId]'s games.
     *
     * Each SOLVED scheduling event of [principal] opens an interval; dated occurrences are bucketed into the baseline
     * or the latest interval begun at or before their `playedAt`, and undated ones are only counted as excluded. An
     * encounter is a mistake when the move's weakness eval loss is at least [minEvalLoss] (pawns); moves without an
     * engine evaluation are never mistakes. Rates are percentages, and the change fields are relative percent
     * changes, `null` when there is no baseline, no measured interval or a zero baseline rate.
     *
     * @throws IllegalArgumentException when [minEvalLoss] is not finite and positive.
     * @throws AccountNotFoundException when the account does not exist or [principal] is not connected to it.
     */
    @Transactional(readOnly = true)
    fun getProgress(
        positionId: UUID,
        playerColor: PlayerColor,
        accountId: UUID,
        principal: AuthenticatedPrincipal,
        minEvalLoss: Double,
    ): ProgressResponse {
        require(minEvalLoss.isFinite() && minEvalLoss > 0.0) { "minEvalLoss must be positive and finite" }
        val account = accountOwnershipService.requireConnectedAccountForProgress(accountId, principal)

        val occurrences = positionOccurrenceRepository.findProgressOccurrences(account.id, positionId, playerColor.name)
        val checkpoints = fetchCheckpoints(principal.appUserId, account.id, positionId, playerColor)
        val analysis = engineAnalysisRepository.findByPositionIdWithMoveEvaluations(positionId)
        val evaluations = analysis?.moveEvaluations?.associateBy { it.move }.orEmpty()
        val encounters =
            occurrences.map { occurrence ->
                ProgressEncounter(
                    gameId = occurrence.game.id,
                    playedAt = occurrence.game.playedAt,
                    evalLoss =
                        evaluations[occurrence.movePlayed]?.weaknessEvaluationLoss(
                            analysis?.bestMoveEvalCp,
                            analysis?.bestMoveEvalMate,
                        ),
                    won = occurrence.won(),
                )
            }
        val timeline = timeline(encounters, checkpoints, minEvalLoss)

        return ProgressResponse(
            positionId = positionId,
            playerColor = playerColor.name,
            baseline = timeline.baseline,
            points = timeline.points,
            currentIntervalState = timeline.currentIntervalState,
            excludedUndatedEncounters = timeline.excludedUndatedEncounters,
            mistakeRateChange = timeline.mistakeRateChange,
            winRateChange = relativeChange(timeline.baseline?.winRate, timeline.latest?.winRate),
            assessment = assessment(timeline.baseline, timeline.latest, minEvalLoss),
        )
    }

    /**
     * The interval computation behind [getProgress], shared with the practised-positions list so both report the same
     * figures. [checkpoints] must be oldest first. Pure: reads nothing.
     */
    internal fun timeline(
        encounters: List<ProgressEncounter>,
        checkpoints: List<ProgressCheckpoint>,
        minEvalLoss: Double,
    ): PositionTimeline {
        val baseline = Accumulator()
        val intervals = checkpoints.map { Accumulator() }
        encounters.forEach { encounter ->
            val playedAt = encounter.playedAt ?: return@forEach
            val index = checkpoints.indexOfLast { !it.occurredAt.isAfter(playedAt) }
            val loss = encounter.evalLoss
            (if (index < 0) baseline else intervals[index])
                .add(encounter.gameId, playedAt, loss != null && loss.isFinite() && loss >= minEvalLoss, encounter.won)
        }
        val points =
            intervals.mapIndexedNotNull { index, interval ->
                interval.toPoint(checkpointId = checkpoints[index].id, open = index == checkpoints.lastIndex)
            }
        val latestInterval = intervals.lastOrNull { it.attempts > 0 }
        val baselineResponse = baseline.toBaseline()

        return PositionTimeline(
            baseline = baselineResponse,
            points = points,
            currentIntervalState =
                when {
                    checkpoints.isEmpty() -> ProgressIntervalState.NO_CHECKPOINT
                    intervals.last().attempts == 0 -> ProgressIntervalState.OPEN_AWAITING_EVIDENCE
                    else -> ProgressIntervalState.MEASURED_OPEN
                },
            excludedUndatedEncounters = encounters.count { it.playedAt == null },
            mistakeRateChange = relativeChange(baselineResponse?.mistakeRate, points.lastOrNull()?.mistakeRate),
            baselineGames = baseline.games,
            latestGames = latestInterval?.games ?: 0,
        )
    }

    private fun PositionOccurrence.won(): Boolean =
        game.whiteOutcome == if (playerColor == PlayerColor.WHITE.name) PracticalOutcome.WIN else PracticalOutcome.LOSS

    private fun fetchCheckpoints(
        appUserId: UUID,
        accountId: UUID,
        positionId: UUID,
        playerColor: PlayerColor,
    ): List<ProgressCheckpoint> =
        puzzleSchedulingEventRepository
            .findHistory(appUserId, accountId, listOf(positionId), playerColor.name)
            .filter { it.eventType == SchedulingEventType.SOLVED }
            .map { ProgressCheckpoint(it.id, it.occurredAt) }
            .sortedWith(ProgressCheckpoint.OLDEST_FIRST)

    /** The rate counts losses of at least [minEvalLoss], so it is a band's rate only at that band's lower bound. */
    private fun rateNouns(minEvalLoss: Double): Pair<String, String> =
        when (minEvalLoss) {
            EvaluationLossPolicy.THRESHOLD_INACCURACY -> "inaccuracy" to "inaccuracies"
            EvaluationLossPolicy.THRESHOLD_BLUNDER -> "blunder" to "blunders"
            else -> "mistake" to "mistakes"
        }

    private fun assessment(
        baseline: ProgressBaseline?,
        latest: ProgressPoint?,
        minEvalLoss: Double,
    ): String {
        if (baseline == null || latest == null) {
            return "More played encounters are needed to assess progress."
        }

        val (noun, plural) = rateNouns(minEvalLoss)
        val mistakeTrend = latest.mistakeRate.compareTo(baseline.mistakeRate)
        val winTrend = latest.winRate.compareTo(baseline.winRate)
        if (mistakeTrend == 0 && winTrend == 0) {
            return "Your $noun rate and win rate stayed the same."
        }

        val mistakeClause =
            when {
                mistakeTrend < 0 -> "You are making fewer $plural at this position"
                mistakeTrend > 0 -> "You are making more $plural at this position"
                else -> "Your $noun rate stayed the same"
            }
        val winClause =
            when {
                winTrend > 0 -> "your win rate has increased"
                winTrend < 0 -> "your win rate has decreased"
                else -> "your win rate stayed the same"
            }
        val conjunction = if (mistakeTrend == 0 || winTrend == 0 || mistakeTrend != winTrend) "and" else "but"

        return "$mistakeClause, $conjunction $winClause."
    }

    private class Accumulator {
        private val gameIds = mutableSetOf<UUID>()
        val games: Int get() = gameIds.size
        var occurredAt: Instant? = null
            private set
        var attempts: Int = 0
            private set
        private var mistakes: Int = 0
        private var wins: Int = 0

        fun add(
            gameId: UUID,
            playedAt: Instant,
            mistake: Boolean,
            win: Boolean,
        ) {
            occurredAt = occurredAt?.let { maxOf(it, playedAt) } ?: playedAt
            gameIds.add(gameId)
            attempts++
            if (mistake) mistakes++
            if (win) wins++
        }

        fun mistakeRate(): Double = mistakes.toDouble() / attempts * 100

        fun winRate(): Double = wins.toDouble() / attempts * 100

        fun toBaseline(): ProgressBaseline? =
            occurredAt?.let {
                ProgressBaseline(
                    occurredAt = it,
                    mistakeRate = mistakeRate(),
                    winRate = winRate(),
                    sourceEncounterCount = attempts,
                )
            }

        fun toPoint(
            checkpointId: UUID,
            open: Boolean,
        ): ProgressPoint? =
            occurredAt?.let {
                ProgressPoint(
                    checkpointId = checkpointId,
                    occurredAt = it,
                    mistakeRate = mistakeRate(),
                    winRate = winRate(),
                    attempts = attempts,
                    open = open,
                )
            }
    }
}

/** One time a position was reached. [evalLoss] is in pawns, null when the move is unevaluated. */
internal data class ProgressEncounter(
    val gameId: UUID,
    val playedAt: Instant?,
    val evalLoss: Double?,
    val won: Boolean,
)

/** A solved puzzle that opens an interval. */
internal data class ProgressCheckpoint(
    val id: UUID,
    val occurredAt: Instant,
) {
    /** Holds the interval order. */
    companion object {
        val OLDEST_FIRST: Comparator<ProgressCheckpoint> =
            compareBy<ProgressCheckpoint> { it.occurredAt }.thenBy { it.id.toString() }
    }
}

/** Intervals of one position; rates are percentages and games are distinct games with a dated encounter. */
internal data class PositionTimeline(
    val baseline: ProgressBaseline?,
    val points: List<ProgressPoint>,
    val currentIntervalState: ProgressIntervalState,
    val excludedUndatedEncounters: Int,
    val mistakeRateChange: Double?,
    val baselineGames: Int,
    val latestGames: Int,
) {
    /** The latest interval with encounters; [points] holds no empty intervals. */
    val latest: ProgressPoint? get() = points.lastOrNull()
}

/** Relative change in percent; null without both rates or with a zero [before]. */
internal fun relativeChange(
    before: Double?,
    now: Double?,
): Double? = if (before == null || now == null || before == 0.0) null else (now - before) / before * 100
