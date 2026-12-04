package com.chessprobe.dto

import java.time.Instant
import java.util.UUID

/**
 * Body of `GET /api/positions/similar`: positions from the user's games that resemble [queryFen].
 *
 * [mode] is `STRUCTURAL` or `DYNAMIC` (see [com.chessprobe.domain.SimilarityRetrievalMode]), and
 * [dynamicSimilarityApplied] is `true` for every `DYNAMIC` response, including empty fallbacks. [fallbackReason]
 * says why a dynamic search returned no engine-scored results (for example `CAPACITY_EXCEEDED`); `null` otherwise.
 * [queryStatus] is the engine search status for the query position (`null` for structural searches) and
 * [queryAchievedDepth] the depth reached on it (0 when no search ran). For `DYNAMIC` responses that read the
 * stored corpus, [preparationState] (`NOT_STARTED`, `RUNNING`, `READY` or `PARTLY_FAILED`), [preparedPositions] and
 * [totalPositions] say how much of the account's positions were prepared; while `RUNNING` the results come from the
 * prepared ones only. All three are `null` for structural searches and when there was no engine permit for the query.
 * [queryTokensSource] is `STORED` or `ENGINE` (where the query position's tokens came from, also when there turned out
 * to be none) and `null` for structural searches and when the engine was needed and did not answer.
 */
data class SimilarPositionsResponse(
    val queryFen: String,
    val candidatesEvaluated: Int,
    val shortlistedCandidatesCount: Int,
    val engineCompletedCount: Int,
    val dynamicSimilarityApplied: Boolean,
    val fallbackReason: String?,
    val queryStatus: String?,
    val queryAchievedDepth: Int,
    val queryPrincipalVariations: List<PrincipalVariationDto>,
    val results: List<SimilarPositionResult>,
    val mode: String = "STRUCTURAL",
    val preparationState: String? = null,
    val preparedPositions: Int? = null,
    val totalPositions: Int? = null,
    val queryTokensSource: String? = null,
)

/** An engine principal variation; [rank] is its MultiPV index. */
data class PrincipalVariationDto(
    val rank: Int,
    val moves: List<String>,
    val achievedDepth: Int,
)

/**
 * One similar position with its scores and where it occurred in the user's games.
 *
 * Results are ranked by [score]. [searchStatus] is the engine search status for this position and [achievedDepth]
 * the depth reached; `null` and 0 respectively when no search ran.
 */
data class SimilarPositionResult(
    val rank: Int,
    val score: Double,
    val staticScore: Double,
    val dynamicScore: Double,
    val positionId: UUID,
    val fen: String,
    val canonicalFen: String,
    val searchStatus: String?,
    val achievedDepth: Int,
    val principalVariations: List<PrincipalVariationDto>,
    val occurrences: List<SimilarPositionOccurrenceDto>,
    /** Every time the account reached this position with the searched colour; [occurrences] may list fewer. */
    val timesReached: Int = 0,
)

/** A game in which the user reached a similar position; [chessComUrl] is `null` when no game link can be built. */
data class SimilarPositionOccurrenceDto(
    val id: UUID,
    val platformGameId: String,
    val playedMove: String,
    val plyNumber: Int,
    val playerColor: String,
    val playedAt: Instant?,
    val opponentUsername: String?,
    val timeControl: String?,
    val gameResult: String?,
    val chessComUrl: String?,
)
