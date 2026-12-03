package com.chessprobe.service

import com.chessprobe.config.PracticalEvidenceProperties
import com.chessprobe.domain.PositionOccurrence
import com.chessprobe.domain.PracticalOutcome
import com.chessprobe.domain.TimeControl
import org.springframework.stereotype.Service
import java.time.Instant
import java.time.temporal.ChronoUnit
import java.util.UUID

/**
 * Identifies the set of games whose results count as practical evidence for one position/side.
 *
 * @property chessAccountId account whose occurrences are counted.
 * @property positionId position reached in those games.
 * @property playerColor side the account played, `WHITE` or `BLACK`.
 * @property decisionSan when set, only games where the account played this SAN move from the position count;
 *   `null` counts every move.
 */
data class PracticalEvidenceScope(
    val chessAccountId: UUID,
    val positionId: UUID,
    val playerColor: String,
    val decisionSan: String? = null,
)

/**
 * Game-result evidence for one [PracticalEvidenceScope], each game counted once however often the position recurred.
 *
 * @property scope the scope this summary answers.
 * @property candidateGames distinct games matching the scope, before eligibility checks.
 * @property eligibleGames games with a usable result: `wins + draws + losses`.
 * @property ineligibleGames games outside the observation window or in an unsupported variant.
 * @property excludedGames games dropped for data problems (bad colour, malformed/oversize PGN header,
 *   unnormalizable result).
 * @property wins eligible games the account won.
 * @property draws eligible games drawn.
 * @property losses eligible games the account lost.
 * @property sideCorroborationConflictGames candidate games whose stored/PGN player names contradict
 *   [PracticalEvidenceScope.playerColor]; informational, these games are still counted by their outcome.
 * @property scoreRate `(wins + 0.5 * draws) / eligibleGames` in [0, 1]; `null` when there are no eligible games.
 */
data class PracticalEvidenceSummary(
    val scope: PracticalEvidenceScope,
    val candidateGames: Int,
    val eligibleGames: Int,
    val ineligibleGames: Int,
    val excludedGames: Int,
    val wins: Int,
    val draws: Int,
    val losses: Int,
    val sideCorroborationConflictGames: Int,
    val scoreRate: Double?,
)

/**
 * Result counts for one time control; ineligible and excluded games are dropped rather than counted.
 *
 * @property eligibleGames `wins + draws + losses`.
 * @property wins games the account won.
 * @property draws games drawn.
 * @property losses games the account lost.
 * @property scoreRate `(wins + 0.5 * draws) / eligibleGames` in [0, 1]; `null` when [eligibleGames] is 0.
 */
data class TimeControlPracticalTally(
    val eligibleGames: Int,
    val wins: Int,
    val draws: Int,
    val losses: Int,
    val scoreRate: Double?,
)

internal data class ScopeOutcomeTally(
    val wins: Int = 0,
    val draws: Int = 0,
    val losses: Int = 0,
    val ineligibleGames: Int = 0,
    val excludedGames: Int = 0,
    val sideCorroborationConflictGames: Int = 0,
) {
    fun toSummary(
        scope: PracticalEvidenceScope,
        candidateGames: Int,
    ): PracticalEvidenceSummary {
        val eligibleGames = wins + draws + losses
        return PracticalEvidenceSummary(
            scope = scope,
            candidateGames = candidateGames,
            eligibleGames = eligibleGames,
            ineligibleGames = ineligibleGames,
            excludedGames = excludedGames,
            wins = wins,
            draws = draws,
            losses = losses,
            sideCorroborationConflictGames = sideCorroborationConflictGames,
            scoreRate =
                if (eligibleGames == 0) {
                    null
                } else {
                    (wins + 0.5 * draws) / eligibleGames
                },
        )
    }
}

/**
 * Turns the game results behind position occurrences into win/draw/loss evidence, applying the optional
 * `observationWindowDays` from [PracticalEvidenceProperties] (games before `asOf - window`, by `playedAt` or
 * else `createdAt`, are ineligible). Pure in-memory computation over the occurrences passed in; no DB access.
 */
@Service
class PracticalEvidenceService(
    private val gameOutcomeNormalizer: GameOutcomeNormalizer,
    private val properties: PracticalEvidenceProperties,
) {
    /**
     * Summarizes each of [scopes] from [occurrences] (which should be preloaded with their game, position and account).
     *
     * A scope for an account other than [chessAccountId] gets an all-zero summary. [accountUsername] is used to
     * corroborate which side the account played.
     */
    fun summarize(
        chessAccountId: UUID,
        accountUsername: String,
        occurrences: List<PositionOccurrence>,
        scopes: Set<PracticalEvidenceScope>,
        asOf: Instant,
    ): Map<PracticalEvidenceScope, PracticalEvidenceSummary> {
        val normalizationCache = mutableMapOf<NormalizationKey, NormalizedGameOutcome>()
        val occurrencesByScope =
            occurrences.groupBy {
                OccurrenceScopeKey(
                    chessAccountId = it.chessAccount.id,
                    positionId = it.position.id,
                    playerColor = it.playerColor,
                )
            }
        val windowStart =
            properties.observationWindowDays?.let {
                asOf.minus(it, ChronoUnit.DAYS)
            }

        return scopes.associateWith { scope ->
            val candidateOccurrences = filterCandidateOccurrences(scope, occurrencesByScope, chessAccountId)
            val tally =
                accumulateScopeTally(
                    candidateOccurrences = candidateOccurrences,
                    scope = scope,
                    accountUsername = accountUsername,
                    windowStart = windowStart,
                    normalizationCache = normalizationCache,
                )
            tally.toSummary(scope, candidateOccurrences.size)
        }
    }

    /**
     * Tallies results of [chessAccountId]'s games as [playerColor], optionally limited to [positionId], keyed by
     * [TimeControl] name. Games whose time control is not recognized are omitted, as are time controls with no
     * matching games.
     */
    fun summarizeByTimeControl(
        chessAccountId: UUID,
        accountUsername: String,
        occurrences: List<PositionOccurrence>,
        playerColor: String,
        asOf: Instant,
        positionId: UUID? = null,
    ): Map<String, TimeControlPracticalTally> {
        val windowStart =
            properties.observationWindowDays?.let {
                asOf.minus(it, ChronoUnit.DAYS)
            }

        val filteredOccurrences =
            filterTimeControlOccurrences(
                occurrences = occurrences,
                chessAccountId = chessAccountId,
                playerColor = playerColor,
                positionId = positionId,
            )

        return filteredOccurrences
            .groupBy { TimeControl.fromExternal(it.game.timeControl) }
            .mapNotNull { (tcEnum, occs) ->
                tcEnum?.let {
                    it.name to tallyTimeControlOccurrences(occs, playerColor, accountUsername, windowStart)
                }
            }.toMap()
    }

    private fun filterTimeControlOccurrences(
        occurrences: List<PositionOccurrence>,
        chessAccountId: UUID,
        playerColor: String,
        positionId: UUID?,
    ): List<PositionOccurrence> =
        occurrences
            .asSequence()
            .filter { it.chessAccount.id == chessAccountId }
            .filter { it.playerColor == playerColor }
            .filter { positionId == null || it.position.id == positionId }
            .distinctBy { it.game.id }
            .toList()

    private fun tallyTimeControlOccurrences(
        occurrences: List<PositionOccurrence>,
        playerColor: String,
        accountUsername: String,
        windowStart: Instant?,
    ): TimeControlPracticalTally {
        var wins = 0
        var draws = 0
        var losses = 0

        for (occurrence in occurrences) {
            val game = occurrence.game
            val observationTime = game.playedAt ?: game.createdAt
            if (windowStart != null && observationTime.isBefore(windowStart)) {
                continue
            }

            val normalized =
                gameOutcomeNormalizer.normalize(
                    game,
                    playerColor,
                    accountUsername,
                )

            if (normalized.ineligibilityReason != null || normalized.exclusionReason != null) {
                continue
            }

            when (normalized.outcome) {
                PracticalOutcome.WIN -> wins++
                PracticalOutcome.DRAW -> draws++
                PracticalOutcome.LOSS -> losses++
                null -> {}
            }
        }

        val eligibleGames = wins + draws + losses
        val scoreRate =
            if (eligibleGames == 0) {
                null
            } else {
                (wins + 0.5 * draws) / eligibleGames
            }

        return TimeControlPracticalTally(
            eligibleGames = eligibleGames,
            wins = wins,
            draws = draws,
            losses = losses,
            scoreRate = scoreRate,
        )
    }

    internal fun filterCandidateOccurrences(
        scope: PracticalEvidenceScope,
        occurrencesByScope: Map<OccurrenceScopeKey, List<PositionOccurrence>>,
        chessAccountId: UUID,
    ): List<PositionOccurrence> {
        if (scope.chessAccountId != chessAccountId) return emptyList()

        val key =
            OccurrenceScopeKey(
                chessAccountId = scope.chessAccountId,
                positionId = scope.positionId,
                playerColor = scope.playerColor,
            )
        return occurrencesByScope[key]
            .orEmpty()
            .asSequence()
            .filter { it.chessAccount.id == chessAccountId }
            .filter { it.position.id == scope.positionId }
            .filter { it.playerColor == scope.playerColor }
            .filter { scope.decisionSan == null || it.movePlayed == scope.decisionSan }
            .distinctBy { it.game.id }
            .toList()
    }

    internal fun accumulateScopeTally(
        candidateOccurrences: List<PositionOccurrence>,
        scope: PracticalEvidenceScope,
        accountUsername: String,
        windowStart: Instant?,
        normalizationCache: MutableMap<NormalizationKey, NormalizedGameOutcome>,
    ): ScopeOutcomeTally {
        var ineligibleGames = 0
        var excludedGames = 0
        var wins = 0
        var draws = 0
        var losses = 0
        var sideCorroborationConflictGames = 0

        for (occurrence in candidateOccurrences) {
            val game = occurrence.game
            val observationTime = game.playedAt ?: game.createdAt
            if (windowStart != null && observationTime.isBefore(windowStart)) {
                ineligibleGames++
                continue
            }

            val normalized =
                normalizationCache.getOrPut(
                    NormalizationKey(game.id, scope.playerColor),
                ) {
                    gameOutcomeNormalizer.normalize(
                        game,
                        scope.playerColor,
                        accountUsername,
                    )
                }

            if (normalized.sideCorroboration == SideCorroboration.CONFLICT) {
                sideCorroborationConflictGames++
            }

            when {
                normalized.ineligibilityReason != null -> ineligibleGames++
                normalized.exclusionReason != null -> excludedGames++
                normalized.outcome == PracticalOutcome.WIN -> wins++
                normalized.outcome == PracticalOutcome.DRAW -> draws++
                normalized.outcome == PracticalOutcome.LOSS -> losses++
                else -> excludedGames++
            }
        }

        return ScopeOutcomeTally(
            wins = wins,
            draws = draws,
            losses = losses,
            ineligibleGames = ineligibleGames,
            excludedGames = excludedGames,
            sideCorroborationConflictGames = sideCorroborationConflictGames,
        )
    }

    internal data class NormalizationKey(
        val gameId: UUID,
        val authoritativeColor: String,
    )

    internal data class OccurrenceScopeKey(
        val chessAccountId: UUID,
        val positionId: UUID,
        val playerColor: String,
    )
}
