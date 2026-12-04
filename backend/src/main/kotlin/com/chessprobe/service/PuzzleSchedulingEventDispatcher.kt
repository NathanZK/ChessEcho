package com.chessprobe.service

import com.chessprobe.domain.AppUser
import com.chessprobe.domain.Game
import com.chessprobe.domain.PositionOccurrence
import com.chessprobe.domain.PuzzleSchedulingEvent
import com.chessprobe.domain.SchedulingEventType
import com.chessprobe.repository.EngineAnalysisRepository
import com.chessprobe.repository.PositionOccurrenceRepository
import com.chessprobe.repository.PuzzleSchedulingEventRepository
import org.springframework.dao.DataIntegrityViolationException
import org.springframework.stereotype.Component
import java.util.UUID

/** Records puzzle-scheduling events when newly imported games revisit positions the importing user has practised. */
@Component
class PuzzleSchedulingEventDispatcher(
    private val positionOccurrenceRepository: PositionOccurrenceRepository,
    private val engineAnalysisRepository: EngineAnalysisRepository,
    private val puzzleSchedulingEventRepository: PuzzleSchedulingEventRepository,
) {
    /**
     * For each occurrence in [savedGames] (all from one account) at one of [affectedPositionIds] whose position and
     * colour [initiatingUser] has practised on that account (a `SOLVED` or `FAILED` event), persists a
     * `GAME_REENCOUNTERED` event and, when the move has an engine evaluation, a `GAME_MISTAKE` (loss >=
     * [WeaknessCalculationService.DEFAULT_MIN_EVAL_LOSS] pawns) or `GAME_HANDLED_SUCCESSFULLY` event, attributed to
     * [initiatingUser] and dated by the game's `playedAt` (else `createdAt`). A guest import (`null` user) has no
     * practice and emits nothing. Idempotent per occurrence and event type; no-op on empty input.
     */
    fun emitSchedulingEvents(
        savedGames: List<Game>,
        initiatingUser: AppUser?,
        affectedPositionIds: Set<UUID>,
    ) {
        if (initiatingUser == null || savedGames.isEmpty() || affectedPositionIds.isEmpty()) return

        val savedGameIds = savedGames.map { it.id }.toSet()
        val accountId = savedGames.first().chessAccount.id
        val practised =
            puzzleSchedulingEventRepository
                .findHistory(initiatingUser.id, accountId, affectedPositionIds, "BOTH")
                .filter { it.eventType == SchedulingEventType.SOLVED || it.eventType == SchedulingEventType.FAILED }
                .map { it.position.id to it.playerColor }
                .toSet()
        if (practised.isEmpty()) return

        fetchRelevantOccurrences(accountId, practised.map { it.first }.toSet())
            .filter { it.game.id in savedGameIds && (it.position.id to it.playerColor) in practised }
            .forEach { occurrence -> dispatchEventsForOccurrence(occurrence, initiatingUser) }
    }

    private fun fetchRelevantOccurrences(
        accountId: UUID,
        positionIds: Set<UUID>,
    ): List<PositionOccurrence> =
        positionOccurrenceRepository.findByChessAccountIdAndPlayerColorAndPositionIdIn(
            accountId,
            "WHITE",
            positionIds,
        ) +
            positionOccurrenceRepository.findByChessAccountIdAndPlayerColorAndPositionIdIn(
                accountId,
                "BLACK",
                positionIds,
            )

    private fun dispatchEventsForOccurrence(
        occurrence: PositionOccurrence,
        initiatingUser: AppUser,
    ) {
        val occurredAt = occurrence.game.playedAt ?: occurrence.game.createdAt
        claimSchedulingEvent(
            PuzzleSchedulingEvent(
                appUser = initiatingUser,
                chessAccount = occurrence.chessAccount,
                position = occurrence.position,
                playerColor = occurrence.playerColor,
                eventType = SchedulingEventType.GAME_REENCOUNTERED,
                sourceOccurrence = occurrence,
                occurredAt = occurredAt,
            ),
        )

        val loss = calculateEvaluationLoss(occurrence) ?: return
        claimSchedulingEvent(
            PuzzleSchedulingEvent(
                appUser = initiatingUser,
                chessAccount = occurrence.chessAccount,
                position = occurrence.position,
                playerColor = occurrence.playerColor,
                eventType =
                    if (loss >= WeaknessCalculationService.DEFAULT_MIN_EVAL_LOSS) {
                        SchedulingEventType.GAME_MISTAKE
                    } else {
                        SchedulingEventType.GAME_HANDLED_SUCCESSFULLY
                    },
                sourceOccurrence = occurrence,
                occurredAt = occurredAt,
            ),
        )
    }

    private fun calculateEvaluationLoss(occurrence: PositionOccurrence): Double? {
        val analysis = engineAnalysisRepository.findByPositionIdWithMoveEvaluations(occurrence.position.id)
        val moveEvaluation = analysis?.moveEvaluations?.firstOrNull { it.move == occurrence.movePlayed }
        return moveEvaluation?.weaknessEvaluationLoss(
            analysis?.bestMoveEvalCp,
            analysis?.bestMoveEvalMate,
        )
    }

    /**
     * Inserts [event] and flushes; if a unique-constraint violation shows the same user/occurrence/event type was
     * already claimed, the existing row is kept and the call succeeds.
     *
     * @throws DataIntegrityViolationException when the insert fails and no matching existing claim is found.
     */
    fun claimSchedulingEvent(event: PuzzleSchedulingEvent) {
        try {
            puzzleSchedulingEventRepository.saveAndFlush(event)
        } catch (ex: DataIntegrityViolationException) {
            val sourceOccurrence = requireNotNull(event.sourceOccurrence)
            puzzleSchedulingEventRepository.findExistingClaim(
                event.appUser?.id,
                sourceOccurrence.id,
                event.eventType,
            ) ?: throw ex
        }
    }
}
