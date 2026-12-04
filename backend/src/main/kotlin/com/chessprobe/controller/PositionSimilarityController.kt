package com.chessprobe.controller

import com.chessprobe.domain.ChessAccount
import com.chessprobe.domain.Platform
import com.chessprobe.domain.SimilarityRetrievalMode
import com.chessprobe.dto.PrincipalVariationDto
import com.chessprobe.dto.SimilarPositionOccurrenceDto
import com.chessprobe.dto.SimilarPositionResult
import com.chessprobe.dto.SimilarPositionsResponse
import com.chessprobe.service.AccountOwnershipService
import com.chessprobe.service.AccountSelectionRequiredException
import com.chessprobe.service.auth.AuthenticatedPrincipal
import com.chessprobe.service.auth.UnauthenticatedException
import com.chessprobe.service.similarity.FenPositionValidator
import com.chessprobe.service.similarity.PositionSimilarityService
import com.chessprobe.service.similarity.SimilarPositionMatch
import com.chessprobe.service.similarity.SimilarPositionsResult
import com.chessprobe.web.OptionalAuthenticatedPrincipal
import com.chessprobe.web.SessionAuthenticationFilter
import org.springframework.web.bind.annotation.GetMapping
import org.springframework.web.bind.annotation.RequestAttribute
import org.springframework.web.bind.annotation.RequestMapping
import org.springframework.web.bind.annotation.RequestParam
import org.springframework.web.bind.annotation.RestController
import java.util.UUID

/** Finds positions from an account's games that resemble a given position. */
@RestController
@RequestMapping("/api/positions/similar")
class PositionSimilarityController(
    private val positionSimilarityService: PositionSimilarityService,
    private val accountOwnershipService: AccountOwnershipService,
    private val fenPositionValidator: FenPositionValidator,
) {
    /**
     * Ranks positions from one account's games by similarity to [fen] in [mode] (`STRUCTURAL` or
     * `DYNAMIC`, case-insensitive). The FEN must be loadable with at least four fields, active color `w`/`b`
     * and 8 ranks (see [FenPositionValidator]); legality of the position itself is not checked.
     *
     * Signed-in callers must pass an [accountId] they are connected to (403 otherwise, 404 if unknown;
     * passing [username] gives 400 `ACCOUNT_SELECTION_REQUIRED`). Guests must pass a Chess.com [username]
     * instead (401 with [accountId], 404 if unknown). [limit] is clamped to 1..100. [includeQueryPosition] makes a
     * `STRUCTURAL` search list [fen]'s own position first when the account has played it.
     *
     * 400 `VALIDATION_ERROR` for an invalid FEN or mode, negative [minScore], [depth] outside 4..12,
     * [multiPv] outside 1..5, [maxPositionsPerGame] < 1, [alpha] outside [0.0, 1.0], or neither selector.
     * `DYNAMIC` mode runs Stockfish on the query and shortlisted candidates, so it can be slow.
     */
    @GetMapping
    fun getSimilarPositions(
        @RequestParam fen: String,
        @RequestParam(required = false) accountId: UUID?,
        @RequestParam(required = false) username: String?,
        @RequestParam(required = false) minScore: Double?,
        @RequestParam(defaultValue = "20") limit: Int,
        @RequestParam(defaultValue = "8") depth: Int,
        @RequestParam(defaultValue = "1") multiPv: Int,
        @RequestParam(defaultValue = "STRUCTURAL") mode: String,
        @RequestParam(required = false) excludeGameId: UUID?,
        @RequestParam(defaultValue = "1") maxPositionsPerGame: Int,
        @RequestParam(defaultValue = "0.60") alpha: Double,
        @RequestParam(defaultValue = "false") includeQueryPosition: Boolean,
        @OptionalAuthenticatedPrincipal
        @RequestAttribute(name = SessionAuthenticationFilter.PRINCIPAL_ATTRIBUTE, required = false)
        principal: AuthenticatedPrincipal?,
    ): SimilarPositionsResponse {
        val parsedMode = parseRetrievalMode(mode)
        if (minScore != null && minScore < 0.0) {
            throw IllegalArgumentException("minScore must be non-negative: $minScore")
        }
        if (depth !in 4..12) {
            throw IllegalArgumentException("depth must be between 4 and 12: $depth")
        }
        if (multiPv !in 1..5) {
            throw IllegalArgumentException("multiPv must be between 1 and 5: $multiPv")
        }
        if (maxPositionsPerGame < 1) {
            throw IllegalArgumentException("maxPositionsPerGame must be at least 1: $maxPositionsPerGame")
        }
        if (alpha !in 0.0..1.0 || !alpha.isFinite()) {
            throw IllegalArgumentException("alpha must be finite and between 0.0 and 1.0: $alpha")
        }
        val validatedFen = fenPositionValidator.validateOrthodoxFen(fen)
        val resolvedLimit = limit.coerceIn(1, 100)
        val account = resolveAccount(accountId, username, principal)

        val result =
            positionSimilarityService.findSimilarPositions(
                queryFen = validatedFen,
                account = account,
                minScore = minScore ?: 0.0,
                limit = resolvedLimit,
                depth = depth,
                multiPv = multiPv,
                mode = parsedMode,
                alpha = alpha,
                maxPositionsPerGame = maxPositionsPerGame,
                excludeGameId = excludeGameId,
                includeQueryPosition = includeQueryPosition,
            )

        return toResponse(result)
    }

    private fun parseRetrievalMode(mode: String): SimilarityRetrievalMode =
        try {
            SimilarityRetrievalMode.valueOf(mode.trim().uppercase())
        } catch (_: IllegalArgumentException) {
            throw IllegalArgumentException("Invalid retrieval mode: $mode")
        }

    private fun resolveAccount(
        accountId: UUID?,
        username: String?,
        principal: AuthenticatedPrincipal?,
    ): ChessAccount =
        if (principal != null) {
            if (!username.isNullOrBlank()) {
                throw AccountSelectionRequiredException("An accountId is required for authenticated private data")
            }
            if (accountId == null) {
                throw IllegalArgumentException("Either accountId or username must be provided")
            }
            accountOwnershipService.resolvePrivateRead(accountId, principal)
        } else {
            if (accountId != null) {
                throw UnauthenticatedException("Authentication required to access account by accountId")
            }
            if (username.isNullOrBlank()) {
                throw IllegalArgumentException("Either accountId or username must be provided")
            }
            accountOwnershipService.resolvePrivateRead(Platform.CHESS_COM, username, null)
        }

    private fun toResponse(result: SimilarPositionsResult): SimilarPositionsResponse =
        SimilarPositionsResponse(
            queryFen = result.queryFen,
            candidatesEvaluated = result.candidatesEvaluated,
            shortlistedCandidatesCount = result.shortlistedCandidatesCount,
            engineCompletedCount = result.engineCompletedCount,
            dynamicSimilarityApplied = result.dynamicSimilarityApplied,
            fallbackReason = result.fallbackReason,
            queryStatus = result.queryStatus?.name,
            queryAchievedDepth = result.queryAchievedDepth,
            queryPrincipalVariations =
                result.queryPrincipalVariations.map { pv ->
                    PrincipalVariationDto(
                        rank = pv.rank,
                        moves = pv.moves,
                        achievedDepth = pv.achievedDepth,
                    )
                },
            results = result.results.map { toResult(it) },
            mode = result.mode,
            preparationState = result.preparation?.state?.name,
            preparedPositions = result.preparation?.preparedPositions,
            totalPositions = result.preparation?.totalPositions,
            queryTokensSource = result.queryTokensSource,
        )

    private fun toResult(match: SimilarPositionMatch): SimilarPositionResult =
        SimilarPositionResult(
            rank = match.rank,
            score = match.score,
            staticScore = match.staticScore,
            dynamicScore = match.dynamicScore,
            positionId = match.positionId,
            fen = match.fen,
            canonicalFen = match.canonicalFen,
            searchStatus = match.searchStatus?.name,
            achievedDepth = match.achievedDepth,
            principalVariations =
                match.principalVariations.map { pv ->
                    PrincipalVariationDto(
                        rank = pv.rank,
                        moves = pv.moves,
                        achievedDepth = pv.achievedDepth,
                    )
                },
            timesReached = match.timesReached,
            occurrences =
                match.occurrences.map { occ ->
                    SimilarPositionOccurrenceDto(
                        id = occ.id,
                        platformGameId = occ.platformGameId,
                        playedMove = occ.playedMove,
                        plyNumber = occ.plyNumber,
                        playerColor = occ.playerColor,
                        playedAt = occ.playedAt,
                        opponentUsername = occ.opponentUsername,
                        timeControl = occ.timeControl,
                        gameResult = occ.gameResult,
                        chessComUrl = occ.chessComUrl,
                    )
                },
        )
}
