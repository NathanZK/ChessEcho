package com.chessprobe.service

import com.chessprobe.domain.DecisionSeverity
import com.chessprobe.domain.PositionOccurrence
import com.chessprobe.domain.TimeControl
import com.chessprobe.dto.LongDecisionOccurrenceResponse
import com.chessprobe.dto.LongDecisionPageResponse
import com.chessprobe.repository.PositionOccurrenceRepository
import com.chessprobe.service.auth.AuthenticatedPrincipal
import com.chessprobe.service.similarity.ChessComUrlBuilder
import org.springframework.data.domain.PageRequest
import org.springframework.stereotype.Service
import org.springframework.transaction.annotation.Transactional
import java.util.UUID

/**
 * Pages through an account's position occurrences where the player spent a long time on the move,
 * filtered by time control, a minimum think time and/or a minimum [DecisionSeverity] from [DecisionTimingPolicy].
 */
@Service
class LongDecisionService(
    private val accountOwnershipService: AccountOwnershipService,
    private val positionOccurrenceRepository: PositionOccurrenceRepository,
    private val chessComUrlBuilder: ChessComUrlBuilder,
    private val decisionTimingPolicy: DecisionTimingPolicy,
) {
    /** Overload of [findLongDecisions] filtering by [thresholdSeconds] (seconds, must be > 0) alone. */
    @Transactional(readOnly = true)
    fun findLongDecisions(
        accountId: UUID,
        timeControl: TimeControl,
        thresholdSeconds: Int,
        page: Int,
        size: Int,
        principal: AuthenticatedPrincipal,
    ): LongDecisionPageResponse =
        findLongDecisions(
            accountId = accountId,
            timeControl = timeControl,
            minDurationSeconds = null,
            thresholdSeconds = thresholdSeconds,
            minSeverity = null,
            page = page,
            size = size,
            principal = principal,
        )

    /**
     * Returns one page of long-think occurrences for [accountId], most severe first, then longest relative to
     * the speed's Critical threshold, then by occurrence id.
     *
     * A null [timeControl] covers all four speeds, each judged by its own thresholds; games with no
     * [TimeControl] are never returned. [minSeverity] keeps that band and worse. The minimum think time is
     * [minDurationSeconds] when given, else [thresholdSeconds], and applies in addition to [minSeverity].
     * [size] is clamped to 1..100.
     *
     * @throws IllegalArgumentException when none of [minSeverity], [minDurationSeconds] and [thresholdSeconds]
     *   is given, [minSeverity] is `NO_CONCERN` or `UNKNOWN`, [minDurationSeconds] is negative,
     *   [thresholdSeconds] (used alone) is not positive, or [page] < 0.
     * @throws AccountNotFoundException when [accountId] does not exist.
     * @throws ForbiddenAccountException when [principal] is not connected to the account.
     */
    @Transactional(readOnly = true)
    fun findLongDecisions(
        accountId: UUID,
        timeControl: TimeControl?,
        minDurationSeconds: Int?,
        thresholdSeconds: Int?,
        minSeverity: DecisionSeverity?,
        page: Int,
        size: Int,
        principal: AuthenticatedPrincipal,
    ): LongDecisionPageResponse {
        validateInputs(minDurationSeconds, thresholdSeconds, minSeverity, page)

        val minSeconds = minDurationSeconds ?: thresholdSeconds ?: 0
        val account = accountOwnershipService.resolvePrivateRead(accountId, principal)

        val results =
            positionOccurrenceRepository.findLongDecisionOccurrences(
                chessAccountId = account.id,
                timeControls = storedNames(timeControl),
                minRank = minSeverity?.ordinal ?: 0,
                minDurationMs = minSeconds * DecisionTimingPolicy.MS_PER_SECOND,
                thresholds = decisionTimingPolicy.speedThresholds(),
                pageable = PageRequest.of(page, size.coerceIn(MIN_PAGE_SIZE, MAX_PAGE_SIZE)),
            )

        return LongDecisionPageResponse(
            content = results.content.map(::toOccurrenceResponse),
            page = results.number,
            size = results.size,
            totalElements = results.totalElements,
            totalPages = results.totalPages,
            hasNext = results.hasNext(),
        )
    }

    // Upper-cased `Game.timeControl` values of the wanted speeds; STANDARD is Chess-speak for CLASSICAL.
    private fun storedNames(timeControl: TimeControl?): List<String> {
        val names = (timeControl?.let(::listOf) ?: TimeControl.entries).map { it.name }
        return if (TimeControl.CLASSICAL.name in names) names + "STANDARD" else names
    }

    private fun validateInputs(
        minDurationSeconds: Int?,
        thresholdSeconds: Int?,
        minSeverity: DecisionSeverity?,
        page: Int,
    ) {
        require(minDurationSeconds != null || thresholdSeconds != null || minSeverity != null) {
            "At least one of minSeverity, minDurationSeconds, or thresholdSeconds is required"
        }
        require(minSeverity != DecisionSeverity.NO_CONCERN && minSeverity != DecisionSeverity.UNKNOWN) {
            "minSeverity must be MINOR, SIGNIFICANT or CRITICAL"
        }
        minDurationSeconds?.let {
            require(it >= 0) { "minDurationSeconds must be non-negative" }
        }
        if (minDurationSeconds == null && thresholdSeconds != null) {
            require(thresholdSeconds > 0) { "thresholdSeconds must be positive" }
        }
        require(page >= 0) { "page must be non-negative" }
    }

    private fun toOccurrenceResponse(occurrence: PositionOccurrence): LongDecisionOccurrenceResponse {
        val game = occurrence.game
        val timeControl = requireNotNull(TimeControl.fromExternal(game.timeControl))
        val decisionTimeMs = requireNotNull(occurrence.decisionTimeMs)
        return LongDecisionOccurrenceResponse(
            id = occurrence.id,
            gameId = game.id,
            positionId = occurrence.position.id,
            fen = occurrence.position.fen,
            playerColor = occurrence.playerColor,
            plyNumber = occurrence.plyNumber,
            movePlayed = occurrence.movePlayed,
            decisionTimeMs = decisionTimeMs,
            timeControl = timeControl.name,
            platformGameId = game.platformGameId,
            playedAt = game.playedAt,
            opponentUsername =
                when (occurrence.playerColor) {
                    "WHITE" -> game.blackUsername
                    "BLACK" -> game.whiteUsername
                    else -> null
                },
            chessComUrl =
                chessComUrlBuilder.buildExactPlyUrl(
                    platformGameId = game.platformGameId,
                    plyNumber = occurrence.plyNumber,
                    timeControl = game.timeControl,
                ),
            severity = decisionTimingPolicy.classify(timeControl, decisionTimeMs),
        )
    }

    /** Page-size bounds; a requested size outside them is clamped, not rejected. */
    companion object {
        private const val MIN_PAGE_SIZE = 1
        private const val MAX_PAGE_SIZE = 100
    }
}
