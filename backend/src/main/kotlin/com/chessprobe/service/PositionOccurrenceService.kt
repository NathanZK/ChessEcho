package com.chessprobe.service

import com.chessprobe.domain.EngineAnalysis
import com.chessprobe.domain.EvaluationLossSeverity
import com.chessprobe.domain.GamePhase
import com.chessprobe.domain.Platform
import com.chessprobe.domain.PlayerColor
import com.chessprobe.domain.PositionOccurrence
import com.chessprobe.dto.GameAnalysisStatus
import com.chessprobe.dto.PositionOccurrenceDto
import com.chessprobe.dto.PositionOccurrencesResponse
import com.chessprobe.repository.EngineAnalysisRepository
import com.chessprobe.repository.PositionOccurrenceRepository
import com.chessprobe.service.auth.AuthenticatedPrincipal
import org.springframework.stereotype.Service
import org.springframework.transaction.annotation.Transactional
import java.time.Instant
import java.util.UUID

/** Lists every time an account reached one position. */
@Service
class PositionOccurrenceService(
    private val positionOccurrenceRepository: PositionOccurrenceRepository,
    private val engineAnalysisRepository: EngineAnalysisRepository,
    private val accountOwnershipService: AccountOwnershipService,
    private val queue: AccountAnalysisQueue,
    private val gameReviewReader: GameReviewReader,
    private val guestTokens: GuestAnalysisTokens,
) {
    private val objectiveWeaknessAnalyzer = ObjectiveWeaknessAnalyzer()

    /**
     * Returns one page of the occurrences of [positionId] as [playerColor] that match [filter], newest played date
     * first, undated games last, ties by game id then ply. Empty for an unknown or never-reached position.
     *
     * The account is selected as for the weakness list: [accountId] (shared read), else [platform]/[username]
     * (guest only). A guest learns whether a game is analysed only with the account's [guestToken]; without it every
     * `gameAnalysed` is false.
     *
     * @throws IllegalArgumentException for `BOTH`, a negative [page] or a [size] outside 1..100.
     * @throws AccountSelectionRequiredException when a signed-in caller omits [accountId].
     * @throws AccountNotFoundException when the account does not exist.
     */
    @Transactional(readOnly = true)
    fun listOccurrences(
        positionId: UUID,
        playerColor: PlayerColor,
        platform: Platform,
        username: String,
        accountId: UUID?,
        principal: AuthenticatedPrincipal?,
        filter: OccurrenceFilter,
        page: Int,
        size: Int,
        guestToken: String? = null,
    ): PositionOccurrencesResponse {
        require(playerColor != PlayerColor.BOTH) { "playerColor must be WHITE or BLACK" }
        require(page >= 0) { "page must be non-negative: $page" }
        require(size in 1..MAX_PAGE_SIZE) { "size must be between 1 and $MAX_PAGE_SIZE: $size" }

        val account =
            if (accountId != null) {
                accountOwnershipService.resolveSharedAccount(accountId, principal)
            } else {
                accountOwnershipService.resolvePrivateRead(platform, username, principal)
            }
        // shortcut: loads every occurrence of the position and pages in memory (phase is computed from the FEN);
        // page in SQL if one position reaches thousands of occurrences.
        val matching =
            positionOccurrenceRepository
                .findByChessAccountIdAndPlayerColorOrBothAndPositionIdIn(account.id, playerColor.name, setOf(positionId))
                .filter { objectiveWeaknessAnalyzer.matches(filter, it) }
                .sortedWith(
                    compareBy<PositionOccurrence, Instant?>(nullsLast(reverseOrder())) { it.game.playedAt }
                        .thenBy { it.game.id.toString() }
                        .thenBy { it.plyNumber },
                )
        val from = (page.toLong() * size).coerceAtMost(matching.size.toLong()).toInt()
        val totalPages = (matching.size + size - 1) / size

        return PositionOccurrencesResponse(
            page = page,
            size = size,
            totalElements = matching.size.toLong(),
            totalPages = totalPages,
            hasNext = page < totalPages - 1,
            occurrences =
                toDtos(
                    positionId,
                    matching.drop(from).take(size),
                    canSeeAnalysis = principal != null || guestTokens.matches(account.id, guestToken),
                ),
        )
    }

    private fun toDtos(
        positionId: UUID,
        occurrences: List<PositionOccurrence>,
        canSeeAnalysis: Boolean,
    ): List<PositionOccurrenceDto> {
        if (occurrences.isEmpty()) return emptyList()
        val analysis = engineAnalysisRepository.findByPositionIdInWithMoveEvaluations(setOf(positionId)).firstOrNull()
        val analysed = if (canSeeAnalysis) analysedGameIds(occurrences) else emptySet()
        return occurrences.map { toDto(it, analysis, it.game.id in analysed) }
    }

    private fun analysedGameIds(occurrences: List<PositionOccurrence>): Set<UUID> {
        val account = occurrences.first().chessAccount
        return gameReviewReader
            .review(occurrences.map { it.game }.distinctBy { it.id }, account.username, queue.keys(account.id))
            .filter { it.status == GameAnalysisStatus.ANALYZED }
            .map { it.game.id }
            .toSet()
    }

    private fun toDto(
        occurrence: PositionOccurrence,
        analysis: EngineAnalysis?,
        gameAnalysed: Boolean,
    ): PositionOccurrenceDto {
        val loss =
            analysis
                ?.moveEvaluations
                ?.find { it.move == occurrence.movePlayed }
                ?.weaknessEvaluationLoss(analysis.bestMoveEvalCp, analysis.bestMoveEvalMate)
        val severity = EvaluationLossPolicy.classify(loss)
        return PositionOccurrenceDto(
            gameId = occurrence.game.id,
            platformGameId = occurrence.game.platformGameId,
            plyNumber = occurrence.plyNumber,
            playedAt = occurrence.game.playedAt,
            movePlayed = occurrence.movePlayed,
            evalLoss = loss.takeIf { severity != EvaluationLossSeverity.UNEVALUATED },
            severity = severity,
            phase = GamePhase.valueOf(objectiveWeaknessAnalyzer.classifyPhase(occurrence.position.fen, occurrence.plyNumber)),
            timeControl = occurrence.game.timeControl,
            gameAnalysed = gameAnalysed,
        )
    }

    private companion object {
        const val MAX_PAGE_SIZE = 100
    }
}
