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
 * filtered by time control, a minimum think time and/or a [DecisionSeverity] band from [DecisionTimingPolicy].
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
            severity = null,
            page = page,
            size = size,
            principal = principal,
        )

    /**
     * Returns one page of long-think occurrences for [accountId] in [timeControl], longest think time first.
     *
     * The minimum think time is [minDurationSeconds] when given, else [thresholdSeconds]; it is intersected with
     * the [severity] band for [timeControl]. An empty bound yields an empty page without querying. [size] is
     * clamped to 1..100. Any authenticated [principal] may read the account (shared access).
     *
     * @throws IllegalArgumentException when none of [severity], [minDurationSeconds] and [thresholdSeconds] is
     *   given, [minDurationSeconds] is negative, [thresholdSeconds] (used alone) is not positive, or [page] < 0.
     * @throws AccountNotFoundException when [accountId] does not exist.
     */
    @Transactional(readOnly = true)
    fun findLongDecisions(
        accountId: UUID,
        timeControl: TimeControl,
        minDurationSeconds: Int?,
        thresholdSeconds: Int?,
        severity: DecisionSeverity?,
        page: Int,
        size: Int,
        principal: AuthenticatedPrincipal,
    ): LongDecisionPageResponse {
        validateInputs(minDurationSeconds, thresholdSeconds, severity, page)

        val effectiveSeconds = minDurationSeconds ?: thresholdSeconds ?: 0
        val pageSize = size.coerceIn(MIN_PAGE_SIZE, MAX_PAGE_SIZE)
        val account = accountOwnershipService.resolveSharedAccount(accountId, principal)

        val bounds =
            decisionTimingPolicy.calculateEffectiveBounds(
                userMinDurationSeconds = effectiveSeconds,
                severity = severity,
                timeControl = timeControl,
            )

        if (bounds.isEmpty) {
            return LongDecisionPageResponse(
                content = emptyList(),
                page = page,
                size = pageSize,
                totalElements = 0,
                totalPages = 0,
                hasNext = false,
            )
        }

        val results =
            positionOccurrenceRepository.findLongDecisionOccurrences(
                chessAccountId = account.id,
                timeControl = timeControl.name,
                effectiveMinMs = bounds.minMs,
                effectiveMaxMs = bounds.maxMs,
                pageable = PageRequest.of(page, pageSize),
            )

        return LongDecisionPageResponse(
            content = results.content.map { toOccurrenceResponse(it, timeControl) },
            page = results.number,
            size = results.size,
            totalElements = results.totalElements,
            totalPages = results.totalPages,
            hasNext = results.hasNext(),
        )
    }

    private fun validateInputs(
        minDurationSeconds: Int?,
        thresholdSeconds: Int?,
        severity: DecisionSeverity?,
        page: Int,
    ) {
        require(minDurationSeconds != null || thresholdSeconds != null || severity != null) {
            "At least one of severity, minDurationSeconds, or thresholdSeconds is required"
        }
        minDurationSeconds?.let {
            require(it >= 0) { "minDurationSeconds must be non-negative" }
        }
        if (minDurationSeconds == null && thresholdSeconds != null) {
            require(thresholdSeconds > 0) { "thresholdSeconds must be positive" }
        }
        require(page >= 0) { "page must be non-negative" }
    }

    private fun toOccurrenceResponse(
        occurrence: PositionOccurrence,
        timeControl: TimeControl,
    ): LongDecisionOccurrenceResponse {
        val game = occurrence.game
        val decisionTimeMs = requireNotNull(occurrence.decisionTimeMs)
        return LongDecisionOccurrenceResponse(
            id = occurrence.id,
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
