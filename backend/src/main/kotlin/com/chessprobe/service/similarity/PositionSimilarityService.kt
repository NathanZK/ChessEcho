package com.chessprobe.service.similarity

import com.chessprobe.domain.ChessAccount
import com.chessprobe.domain.EngineAnalysis
import com.chessprobe.domain.PositionOccurrence
import com.chessprobe.domain.SimilarityRetrievalMode
import com.chessprobe.domain.continuation.ContinuationResult
import com.chessprobe.domain.continuation.PrincipalVariation
import com.chessprobe.domain.continuation.SearchStatus
import com.chessprobe.repository.EngineAnalysisRepository
import com.chessprobe.repository.PositionOccurrenceRepository
import com.chessprobe.service.DynamicAnalysisOptions
import com.chessprobe.service.GameOutcomeNormalizer
import com.chessprobe.service.StockfishService
import com.chessprobe.similarity.CandidateContinuation
import com.chessprobe.similarity.DynamicInvertedIndex
import com.chessprobe.similarity.DynamicTacticalScorer
import com.chessprobe.similarity.PositionInvertedIndex
import com.chessprobe.similarity.PositionSimilarityScorer
import com.chessprobe.similarity.PositionTokenExtractor
import com.chessprobe.similarity.RankedDynamicMatch
import com.chessprobe.similarity.RankedPositionMatch
import com.chessprobe.similarity.ScoredCandidate
import org.slf4j.LoggerFactory
import org.springframework.beans.factory.annotation.Value
import org.springframework.stereotype.Service
import org.springframework.transaction.annotation.Transactional
import java.time.Instant
import java.util.UUID

/**
 * Outcome of one similarity query against an account's own positions.
 *
 * Empty [results] with a `null` [fallbackReason] means nothing qualified; with a non-null reason the
 * dynamic search degraded (see [fallbackReason]).
 *
 * @property queryFen the validated, trimmed query FEN.
 * @property candidatesEvaluated candidates scored by the index before qualification; 0 when the search
 *   stopped early.
 * @property shortlistedCandidatesCount size of [results] after the per-game diversity cap and limit.
 * @property engineCompletedCount engine searches completed for this query (1 for the query position plus
 *   any candidate searches) in dynamic mode; always 0 in structural mode and on early dynamic exits.
 * @property dynamicSimilarityApplied `true` whenever dynamic mode ran, including degraded results.
 * @property fallbackReason why dynamic results are degraded or empty: `CAPACITY_EXCEEDED`,
 *   `ENGINE_FAILED`, `NO_QUERY_PV`, `NO_DYNAMIC_TOKENS`, or a reason reported by the batch engine run
 *   (e.g. `ENGINE_UNRESPONSIVE`); `null` when not degraded.
 * @property queryStatus engine status for the query position; `null` in structural mode or when no
 *   engine search was attempted.
 * @property queryAchievedDepth engine depth (plies) reached on the query position; 0 when not searched.
 * @property queryPrincipalVariations engine lines for the query position; empty in structural mode.
 * @property results matches best first, with [SimilarPositionMatch.rank] starting at 1.
 * @property mode `STRUCTURAL` or `DYNAMIC`, matching the requested [SimilarityRetrievalMode].
 * @property preparation how far the account's stored continuations had got when a dynamic search read its corpus, so
 *   a partial result can be told from a complete one; `null` in structural mode and on the `CAPACITY_EXCEEDED`
 *   fallback, which reads no corpus.
 */
data class SimilarPositionsResult(
    val queryFen: String,
    val candidatesEvaluated: Int,
    val shortlistedCandidatesCount: Int,
    val engineCompletedCount: Int,
    val dynamicSimilarityApplied: Boolean,
    val fallbackReason: String?,
    val queryStatus: SearchStatus?,
    val queryAchievedDepth: Int,
    val queryPrincipalVariations: List<PrincipalVariation>,
    val results: List<SimilarPositionMatch>,
    val mode: String = "STRUCTURAL",
    val preparation: PreparationProgress? = null,
)

/**
 * One similar position from the account's games, with the occurrences that qualified it.
 *
 * Scores are BM25 relevance values: non-negative, unbounded, and comparable only within one query.
 *
 * @property rank 1-based position in [SimilarPositionsResult.results].
 * @property score the ranking score: equals [staticScore] in structural mode and [dynamicScore] in
 *   dynamic mode.
 * @property staticScore structural token score; 0.0 in dynamic mode.
 * @property dynamicScore tactical-continuation score; 0.0 in structural mode. In a degraded dynamic
 *   result it is the index retrieval score rather than the engine-based rerank score.
 * @property positionId id of the matched position.
 * @property fen the stored FEN in structural mode; the 4-field canonical FEN in dynamic mode.
 * @property canonicalFen FEN reduced to placement, side to move, castling and en passant.
 * @property searchStatus engine status for this candidate; `null` in structural mode.
 * @property achievedDepth engine depth (plies) for this candidate; 0 in structural mode.
 * @property principalVariations engine lines for this candidate; empty unless dynamic reranking ran.
 * @property occurrences the account's moves from this position, filtered to the side to move, a
 *   non-blank move and (when requested) a game other than the excluded one, then trimmed by the per-game
 *   diversity cap; never empty.
 */
data class SimilarPositionMatch(
    val rank: Int,
    val score: Double,
    val staticScore: Double,
    val dynamicScore: Double,
    val positionId: UUID,
    val fen: String,
    val canonicalFen: String,
    val searchStatus: SearchStatus?,
    val achievedDepth: Int,
    val principalVariations: List<PrincipalVariation>,
    val occurrences: List<SimilarOccurrenceDto>,
)

/**
 * A single time the account reached a similar position and the move it played there.
 *
 * @property id the position occurrence id.
 * @property platformGameId the game's id on its source platform.
 * @property playedMove the move the account played, as stored on the occurrence.
 * @property plyNumber ply index of the position within the game.
 * @property playerColor the account's color in that game (`WHITE` or `BLACK`).
 * @property playedAt when the game was played; `null` if unknown.
 * @property opponentUsername the other player's username; `null` if [playerColor] is unrecognized or the
 *   name is missing.
 * @property timeControl the game's time control as imported; `null` if unknown.
 * @property gameResult the result from the account's perspective (for example `Won by checkmate`), or the
 *   raw stored result when it cannot be normalized; `null` if unknown.
 * @property chessComUrl Chess.com link opening the game at [plyNumber]; `null` when none can be built
 *   (see [ChessComUrlBuilder.buildExactPlyUrl]).
 */
data class SimilarOccurrenceDto(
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

private data class DynamicQueryResolution(
    val tokens: Map<String, Double> = emptyMap(),
    val principalVariations: List<PrincipalVariation> = emptyList(),
    val failure: DynamicQueryFailure? = null,
) {
    companion object {
        fun success(
            tokens: Map<String, Double>,
            pvs: List<PrincipalVariation>,
        ) = DynamicQueryResolution(tokens = tokens, principalVariations = pvs)

        fun error(
            reason: String,
            status: SearchStatus,
            depth: Int,
        ) = DynamicQueryResolution(failure = DynamicQueryFailure(reason, status, depth))
    }
}

private data class DynamicQueryFailure(
    val fallbackReason: String,
    val status: SearchStatus,
    val achievedDepth: Int,
)

/**
 * Finds positions in an account's own games that resemble a query position, in structural (static token)
 * or dynamic (tactical continuation) mode.
 *
 * Structural mode is read-only and uses the cached static index. Dynamic mode may run Stockfish on the
 * query and on uncached candidates, is gated by [SimilarityConcurrencyManager], and degrades to a result
 * with a [SimilarPositionsResult.fallbackReason] instead of throwing on engine failure or lack of capacity.
 * At most `chess.similarity.dynamic.candidate-budget` (default 100) candidates are retrieved from the
 * dynamic index per query.
 */
@Service
@Suppress("LargeClass")
class PositionSimilarityService(
    private val corpusProvider: PersonalPositionCorpusProvider,
    private val occurrenceRepository: PositionOccurrenceRepository,
    private val tokenExtractor: PositionTokenExtractor,
    private val scorer: PositionSimilarityScorer,
    private val urlBuilder: ChessComUrlBuilder,
    private val validator: FenPositionValidator,
    private val cache: PositionSimilarityCache,
    private val stockfishService: StockfishService,
    private val concurrencyManager: SimilarityConcurrencyManager,
    private val dynamicScorer: DynamicTacticalScorer,
    private val gameOutcomeNormalizer: GameOutcomeNormalizer,
    private val dynamicCache: DynamicSimilarityCache,
    private val personalDynamicCorpusProvider: PersonalDynamicCorpusProvider,
    private val engineAnalysisRepository: EngineAnalysisRepository,
    @Value("\${chess.similarity.dynamic.candidate-budget:100}")
    private val candidateBudget: Int = MAX_ENGINE_SHORTLIST,
    private val preparationService: SimilarityPreparationService? = null,
) {
    private val log = LoggerFactory.getLogger(javaClass)

    /**
     * Same as the full overload with [DEFAULT_ALPHA] and [DEFAULT_MAX_POSITIONS_PER_GAME].
     */
    @Transactional(readOnly = true)
    fun findSimilarPositions(
        queryFen: String,
        account: ChessAccount,
        minScore: Double = 0.0,
        limit: Int = DEFAULT_LIMIT,
        depth: Int = DEFAULT_DEPTH,
        multiPv: Int = DEFAULT_MULTI_PV,
        mode: SimilarityRetrievalMode = SimilarityRetrievalMode.STRUCTURAL,
        excludeGameId: UUID? = null,
    ): SimilarPositionsResult =
        findSimilarPositions(
            queryFen = queryFen,
            account = account,
            minScore = minScore,
            limit = limit,
            depth = depth,
            multiPv = multiPv,
            mode = mode,
            alpha = DEFAULT_ALPHA,
            maxPositionsPerGame = DEFAULT_MAX_POSITIONS_PER_GAME,
            excludeGameId = excludeGameId,
        )

    /**
     * Returns up to [limit] (clamped to 1..[MAX_LIMIT]) positions from [account]'s games with the same side
     * to move as [queryFen], ranked by similarity in the requested [mode]. Structural mode never returns the
     * query position itself.
     *
     * Only occurrences where the account was the side to move and a move was recorded count; games equal to
     * [excludeGameId] are skipped, and at most [maxPositionsPerGame] matches may draw from one game (0 or
     * less disables the cap). Structural-only inputs: [minScore], the minimum BM25 score kept, and [alpha],
     * the retrieval weight of pawn-structure tokens in [0.0, 1.0]. Dynamic-only input: [depth], in plies,
     * raised to at least [DYNAMIC_TARGET_DEPTH]. [multiPv] is currently unused; dynamic mode always searches
     * one line.
     *
     * @throws IllegalArgumentException when [queryFen] is not a valid orthodox FEN (see
     *   [FenPositionValidator.validateOrthodoxFen]) or, in structural mode, [alpha] is outside [0.0, 1.0].
     */
    @Transactional(readOnly = true)
    fun findSimilarPositions(
        queryFen: String,
        account: ChessAccount,
        minScore: Double = 0.0,
        limit: Int = DEFAULT_LIMIT,
        depth: Int = DEFAULT_DEPTH,
        multiPv: Int = DEFAULT_MULTI_PV,
        mode: SimilarityRetrievalMode = SimilarityRetrievalMode.STRUCTURAL,
        alpha: Double = DEFAULT_ALPHA,
        maxPositionsPerGame: Int = DEFAULT_MAX_POSITIONS_PER_GAME,
        excludeGameId: UUID? = null,
    ): SimilarPositionsResult {
        val validFen = validator.validateOrthodoxFen(queryFen)
        val resolvedLimit = limit.coerceIn(1, MAX_LIMIT)
        return when (mode) {
            SimilarityRetrievalMode.STRUCTURAL ->
                findStructuralSimilarPositions(validFen, account, minScore, resolvedLimit, alpha, maxPositionsPerGame, excludeGameId)
            SimilarityRetrievalMode.DYNAMIC ->
                findDynamicSimilarPositions(validFen, account, resolvedLimit, depth, multiPv, maxPositionsPerGame, excludeGameId)
        }
    }

    private fun findStructuralSimilarPositions(
        validFen: String,
        account: ChessAccount,
        minScore: Double,
        limit: Int,
        alpha: Double = DEFAULT_ALPHA,
        maxPositionsPerGame: Int = DEFAULT_MAX_POSITIONS_PER_GAME,
        excludeGameId: UUID? = null,
    ): SimilarPositionsResult {
        val queryDoc = tokenExtractor.extractDocument(UUID.randomUUID(), validFen, includeReachability = false)

        val activeTurn = queryDoc.sideToMove
        require(activeTurn == "w" || activeTurn == "b") { "Invalid active turn: $activeTurn" }
        val expectedColor = if (activeTurn == "w") "WHITE" else "BLACK"

        val index = getOrBuildIndex(account) ?: return emptyResult(validFen, mode = "STRUCTURAL")

        val candidateDocs =
            index.queryCandidates(
                queryTerms = queryDoc.terms.keys,
                activeTurn = activeTurn,
                maxCandidates = MAX_CANDIDATES,
                alpha = alpha,
            )
        if (candidateDocs.isEmpty()) {
            return emptyResult(validFen, mode = "STRUCTURAL")
        }

        val scoredMatches = scorer.score(queryDoc, candidateDocs)
        val filtered = scoredMatches.filter { it.score >= minScore }
        if (filtered.isEmpty()) {
            return emptyResult(validFen, mode = "STRUCTURAL")
        }

        val qualifyingMatches = qualifyCandidates(account, filtered, activeTurn, expectedColor, excludeGameId)
        if (qualifyingMatches.isEmpty()) {
            return emptyResult(validFen, mode = "STRUCTURAL")
        }

        val shortlistedMatches = applyDiversityCap(qualifyingMatches, limit, maxPositionsPerGame)
        val results = mapStructuralMatches(shortlistedMatches)

        return SimilarPositionsResult(
            queryFen = validFen,
            candidatesEvaluated = candidateDocs.size,
            shortlistedCandidatesCount = shortlistedMatches.size,
            engineCompletedCount = 0,
            dynamicSimilarityApplied = false,
            fallbackReason = null,
            queryStatus = null,
            queryAchievedDepth = 0,
            queryPrincipalVariations = emptyList(),
            results = results,
            mode = "STRUCTURAL",
        )
    }

    private fun findDynamicSimilarPositions(
        validFen: String,
        account: ChessAccount,
        limit: Int,
        depth: Int,
        multiPv: Int,
        maxPositionsPerGame: Int = DEFAULT_MAX_POSITIONS_PER_GAME,
        excludeGameId: UUID? = null,
    ): SimilarPositionsResult {
        val queryDoc = tokenExtractor.extractDocument(UUID.randomUUID(), validFen, includeReachability = false)
        val activeTurn = queryDoc.sideToMove
        require(activeTurn == "w" || activeTurn == "b") { "Invalid active turn: $activeTurn" }
        val expectedColor = if (activeTurn == "w") "WHITE" else "BLACK"

        return concurrencyManager.withPermitOrFallback(
            onPermitAcquired = {
                // shortcut: while preparation runs, each dynamic search rebuilds the index from the database (an incomplete
                // index must not be cached); on an account with ~100k positions that is slow, so if it hurts, cache the
                // index together with the prepared count it was built at and rebuild only when that count changes.
                // Read before the corpus is built: a RUNNING corpus is incomplete and must not be cached. A failed read
                // only drops the progress from the response and the cache for this search; the search itself still runs.
                val preparation =
                    preparationService?.let { service ->
                        runCatching { service.progress(account.id) }
                            .onFailure { log.warn("Could not read preparation progress for account {}", account.id, it) }
                            .getOrNull()
                    }
                executeDynamicSearch(
                    validFen = validFen,
                    account = account,
                    activeTurn = activeTurn,
                    expectedColor = expectedColor,
                    limit = limit,
                    depth = depth,
                    multiPv = multiPv,
                    maxPositionsPerGame = maxPositionsPerGame,
                    excludeGameId = excludeGameId,
                    cacheIndex = preparationService == null || preparation?.isSettled == true,
                ).copy(preparation = preparation)
            },
            onCapacityExceeded = {
                emptyDynamicResult(
                    queryFen = validFen,
                    fallbackReason = "CAPACITY_EXCEEDED",
                )
            },
        )
    }

    private fun executeDynamicSearch(
        validFen: String,
        account: ChessAccount,
        activeTurn: String,
        expectedColor: String,
        limit: Int,
        depth: Int,
        multiPv: Int,
        maxPositionsPerGame: Int = DEFAULT_MAX_POSITIONS_PER_GAME,
        excludeGameId: UUID? = null,
        cacheIndex: Boolean = true,
    ): SimilarPositionsResult {
        val targetDepth = maxOf(depth, DYNAMIC_TARGET_DEPTH)
        val queryFeatures = resolveDynamicQueryFeatures(validFen, targetDepth)
        if (queryFeatures.failure != null) {
            return emptyDynamicResult(
                queryFen = validFen,
                fallbackReason = queryFeatures.failure.fallbackReason,
                queryStatus = queryFeatures.failure.status,
                queryAchievedDepth = queryFeatures.failure.achievedDepth,
            )
        }

        val scoredCandidates = retrieveScoredCandidates(account, queryFeatures.tokens.keys, activeTurn, cacheIndex)

        val qualifyingMatches = qualifyDynamicCandidates(account.id, scoredCandidates, expectedColor, excludeGameId)
        if (qualifyingMatches.isEmpty()) {
            return emptyDynamicResult(
                queryFen = validFen,
                queryStatus = SearchStatus.COMPLETED,
                queryAchievedDepth = targetDepth,
                queryPrincipalVariations = queryFeatures.principalVariations,
            )
        }

        val queryContinuation =
            ContinuationResult(
                status = SearchStatus.COMPLETED,
                achievedDepth = targetDepth,
                principalVariations = queryFeatures.principalVariations,
            )
        val resolution = resolveCandidateContinuations(validFen, qualifyingMatches, targetDepth, queryContinuation)
        if (resolution.fallbackReason != null) {
            return buildDynamicFallbackResult(
                validFen = validFen,
                totalScored = scoredCandidates.size,
                qualifyingMatches = qualifyingMatches,
                resolution = resolution,
                queryPvs = queryFeatures.principalVariations,
                limit = limit,
                maxPositionsPerGame = maxPositionsPerGame,
            )
        }

        return buildRerankedDynamicResult(
            validFen = validFen,
            totalScored = scoredCandidates.size,
            qualifyingMatches = qualifyingMatches,
            resolution = resolution,
            queryFeatures = queryFeatures,
            targetDepth = targetDepth,
            limit = limit,
            maxPositionsPerGame = maxPositionsPerGame,
        )
    }

    private fun retrieveScoredCandidates(
        account: ChessAccount,
        queryTokens: Set<String>,
        activeTurn: String,
        cacheIndex: Boolean,
    ): List<ScoredCandidate> {
        val build = { DynamicInvertedIndex(personalDynamicCorpusProvider.loadPersonalDynamicPositions(account)) }
        val dynamicIndex = if (cacheIndex) dynamicCache.getOrBuild(account.id, build) else build()
        return dynamicIndex.retrieveCandidates(
            queryTerms = queryTokens,
            activeTurn = activeTurn,
            maxCandidates = candidateBudget,
        )
    }

    private fun buildDynamicFallbackResult(
        validFen: String,
        totalScored: Int,
        qualifyingMatches: List<Pair<ScoredCandidate, List<PositionOccurrence>>>,
        resolution: CandidateContinuationsResolution,
        queryPvs: List<PrincipalVariation>,
        limit: Int,
        maxPositionsPerGame: Int = DEFAULT_MAX_POSITIONS_PER_GAME,
    ): SimilarPositionsResult {
        val fallbackMatches = applyDiversityCap(qualifyingMatches, limit, maxPositionsPerGame)
        val fallbackResults =
            mapDynamicMatches(
                shortlisted = fallbackMatches,
                engineDepth = 10,
                searchStatus = resolution.queryStatus ?: SearchStatus.INTERRUPTED,
            )
        return SimilarPositionsResult(
            queryFen = validFen,
            candidatesEvaluated = totalScored,
            shortlistedCandidatesCount = fallbackMatches.size,
            engineCompletedCount = 1 + resolution.engineCompletedCount,
            dynamicSimilarityApplied = true,
            fallbackReason = resolution.fallbackReason,
            queryStatus = resolution.queryStatus ?: SearchStatus.INTERRUPTED,
            queryAchievedDepth = 10,
            queryPrincipalVariations = queryPvs,
            results = fallbackResults,
            mode = "DYNAMIC",
        )
    }

    private fun buildRerankedDynamicResult(
        validFen: String,
        totalScored: Int,
        qualifyingMatches: List<Pair<ScoredCandidate, List<PositionOccurrence>>>,
        resolution: CandidateContinuationsResolution,
        queryFeatures: DynamicQueryResolution,
        targetDepth: Int,
        limit: Int,
        maxPositionsPerGame: Int = DEFAULT_MAX_POSITIONS_PER_GAME,
    ): SimilarPositionsResult {
        val queryMoves =
            queryFeatures
                .principalVariations
                .firstOrNull()
                ?.moves
                .orEmpty()
        val candidateContinuations =
            qualifyingMatches.map { (cand, _) ->
                CandidateContinuation(
                    positionId = cand.positionId,
                    fen = cand.canonicalFen,
                    canonicalFen = cand.canonicalFen,
                    staticRank = 0,
                    staticScore = 0.0,
                    continuationResult =
                        resolution.continuations[cand.positionId]
                            ?: ContinuationResult(SearchStatus.FAILED, 0, emptyList()),
                )
            }

        val rankedMatches = dynamicScorer.rank(validFen, queryMoves, candidateContinuations)
        val rankedMap = rankedMatches.associateBy { it.positionId }

        val sortedQualifying =
            qualifyingMatches.sortedWith(
                compareBy<Pair<ScoredCandidate, List<PositionOccurrence>>> { (cand, _) ->
                    rankedMap[cand.positionId]?.rank ?: Int.MAX_VALUE
                }.thenBy { it.first.canonicalFen }
                    .thenBy { it.first.positionId },
            )

        val shortlisted = applyDiversityCap(sortedQualifying, limit, maxPositionsPerGame)
        val results = mapRerankedMatches(shortlisted, rankedMap, resolution, targetDepth)

        return SimilarPositionsResult(
            queryFen = validFen,
            candidatesEvaluated = totalScored,
            shortlistedCandidatesCount = shortlisted.size,
            engineCompletedCount = 1 + resolution.engineCompletedCount,
            dynamicSimilarityApplied = true,
            fallbackReason = null,
            queryStatus = SearchStatus.COMPLETED,
            queryAchievedDepth = targetDepth,
            queryPrincipalVariations = queryFeatures.principalVariations,
            results = results,
            mode = "DYNAMIC",
        )
    }

    private fun mapRerankedMatches(
        shortlisted: List<Pair<ScoredCandidate, List<PositionOccurrence>>>,
        rankedMap: Map<UUID, RankedDynamicMatch>,
        resolution: CandidateContinuationsResolution,
        targetDepth: Int,
    ): List<SimilarPositionMatch> =
        shortlisted.mapIndexed { index, (candidate, occs) ->
            val rankedMatch = rankedMap[candidate.positionId]
            val candContinuation = resolution.continuations[candidate.positionId]
            SimilarPositionMatch(
                rank = index + 1,
                score = rankedMatch?.dynamicScore ?: 0.0,
                staticScore = 0.0,
                dynamicScore = rankedMatch?.dynamicScore ?: 0.0,
                positionId = candidate.positionId,
                fen = candidate.canonicalFen,
                canonicalFen = candidate.canonicalFen,
                searchStatus = candContinuation?.status ?: SearchStatus.COMPLETED,
                achievedDepth = candContinuation?.achievedDepth ?: targetDepth,
                principalVariations = candContinuation?.principalVariations.orEmpty(),
                occurrences = occs.map { mapOccurrence(it) },
            )
        }

    private data class CandidateContinuationsResolution(
        val continuations: Map<UUID, ContinuationResult>,
        val fallbackReason: String? = null,
        val queryStatus: SearchStatus? = null,
        val engineCompletedCount: Int = 0,
    )

    private fun fetchExistingAnalyses(positionIds: Set<UUID>): Map<UUID, EngineAnalysis> =
        try {
            engineAnalysisRepository
                .findByPositionIdInWithMoveEvaluations(positionIds)
                .associateBy { it.position.id }
        } catch (_: Exception) {
            emptyMap()
        }

    private fun partitionCandidateAnalyses(
        candidates: List<Pair<ScoredCandidate, List<PositionOccurrence>>>,
        existingAnalyses: Map<UUID, EngineAnalysis>,
        targetDepth: Int,
    ): Pair<MutableMap<UUID, ContinuationResult>, List<Pair<UUID, String>>> {
        val cachedResults = mutableMapOf<UUID, ContinuationResult>()
        val uncachedPairs = mutableListOf<Pair<UUID, String>>()
        for ((candidate, _) in candidates) {
            val analysis = existingAnalyses[candidate.positionId]
            if (analysis != null && analysis.depth >= targetDepth && !analysis.bestMove.isNullOrBlank()) {
                cachedResults[candidate.positionId] =
                    ContinuationResult(
                        status = SearchStatus.COMPLETED,
                        achievedDepth = analysis.depth,
                        principalVariations = listOf(PrincipalVariation(1, listOf(analysis.bestMove!!), analysis.depth)),
                    )
            } else {
                uncachedPairs.add(candidate.positionId to candidate.canonicalFen)
            }
        }
        return cachedResults to uncachedPairs
    }

    private fun resolveCandidateContinuations(
        validFen: String,
        candidates: List<Pair<ScoredCandidate, List<PositionOccurrence>>>,
        targetDepth: Int,
        queryContinuation: ContinuationResult? = null,
    ): CandidateContinuationsResolution {
        val candidatePositionIds = candidates.map { it.first.positionId }.toSet()
        val existingAnalyses = fetchExistingAnalyses(candidatePositionIds)
        val (cachedResults, uncachedPairs) = partitionCandidateAnalyses(candidates, existingAnalyses, targetDepth)

        if (uncachedPairs.isEmpty()) {
            return CandidateContinuationsResolution(
                continuations = cachedResults,
                engineCompletedCount = 0,
            )
        }

        val batchResult =
            try {
                stockfishService.batchResolveContinuations(
                    queryFen = validFen,
                    candidates = uncachedPairs,
                    options =
                        DynamicAnalysisOptions(
                            depth = targetDepth,
                            multiPv = 1,
                            watchdogTimeoutMs = BATCH_WATCHDOG_TIMEOUT_MS,
                        ),
                    knownQueryResult = queryContinuation,
                )
            } catch (_: Exception) {
                return CandidateContinuationsResolution(
                    continuations = cachedResults,
                    fallbackReason = "ENGINE_FAILED",
                    queryStatus = SearchStatus.FAILED,
                )
            }

        if (batchResult.fallbackReason != null) {
            return CandidateContinuationsResolution(
                continuations = cachedResults,
                fallbackReason = batchResult.fallbackReason,
                queryStatus = batchResult.queryResult.status,
                engineCompletedCount = batchResult.engineCompletedCount,
            )
        }

        val mergedContinuations = cachedResults.toMutableMap()
        mergedContinuations.putAll(batchResult.candidateResults)

        return CandidateContinuationsResolution(
            continuations = mergedContinuations,
            engineCompletedCount = batchResult.engineCompletedCount,
        )
    }

    private fun resolveDynamicQueryFeatures(
        validFen: String,
        engineDepth: Int,
    ): DynamicQueryResolution {
        val candidates =
            try {
                stockfishService.analyzeMultiPv(validFen, engineDepth, 1)
            } catch (_: Exception) {
                return DynamicQueryResolution.error("ENGINE_FAILED", SearchStatus.FAILED, 0)
            }

        val moves = candidates.map { it.move }
        if (moves.isEmpty()) {
            return DynamicQueryResolution.error("NO_QUERY_PV", SearchStatus.FAILED, engineDepth)
        }

        val tokens = dynamicScorer.extractDynamicTokens(validFen, moves)
        if (tokens.isEmpty()) {
            return DynamicQueryResolution.error("NO_DYNAMIC_TOKENS", SearchStatus.COMPLETED, engineDepth)
        }

        val pvs = candidates.mapIndexed { i, c -> PrincipalVariation(i + 1, listOf(c.move), engineDepth) }
        return DynamicQueryResolution.success(tokens, pvs)
    }

    private fun qualifyDynamicCandidates(
        accountId: UUID,
        scoredCandidates: List<ScoredCandidate>,
        expectedColor: String,
        excludeGameId: UUID? = null,
    ): List<Pair<ScoredCandidate, List<PositionOccurrence>>> {
        if (scoredCandidates.isEmpty()) return emptyList()
        val candidatePositionIds = scoredCandidates.map { it.positionId }
        val occurrencesByPos = loadOccurrencesForPositions(accountId, candidatePositionIds)

        return scoredCandidates.mapNotNull { candidate ->
            val occs = occurrencesByPos[candidate.positionId].orEmpty()
            val qualifyingOccs =
                occs.filter { occ ->
                    (excludeGameId == null || occ.game.id != excludeGameId) &&
                        occ.playerColor.equals(expectedColor, ignoreCase = true) &&
                        occ.movePlayed.isNotBlank()
                }
            if (qualifyingOccs.isEmpty()) null else candidate to qualifyingOccs
        }
    }

    private fun mapDynamicMatches(
        shortlisted: List<Pair<ScoredCandidate, List<PositionOccurrence>>>,
        engineDepth: Int,
        searchStatus: SearchStatus = SearchStatus.COMPLETED,
    ): List<SimilarPositionMatch> =
        shortlisted.mapIndexed { index, (candidate, occs) ->
            SimilarPositionMatch(
                rank = index + 1,
                score = candidate.score,
                staticScore = 0.0,
                dynamicScore = candidate.score,
                positionId = candidate.positionId,
                fen = candidate.canonicalFen,
                canonicalFen = candidate.canonicalFen,
                searchStatus = searchStatus,
                achievedDepth = engineDepth,
                principalVariations = emptyList(),
                occurrences = occs.map { mapOccurrence(it) },
            )
        }

    private fun emptyDynamicResult(
        queryFen: String,
        fallbackReason: String? = null,
        queryStatus: SearchStatus? = null,
        queryAchievedDepth: Int = 0,
        queryPrincipalVariations: List<PrincipalVariation> = emptyList(),
    ): SimilarPositionsResult =
        SimilarPositionsResult(
            queryFen = queryFen,
            candidatesEvaluated = 0,
            shortlistedCandidatesCount = 0,
            engineCompletedCount = 0,
            dynamicSimilarityApplied = true,
            fallbackReason = fallbackReason,
            queryStatus = queryStatus,
            queryAchievedDepth = queryAchievedDepth,
            queryPrincipalVariations = queryPrincipalVariations,
            results = emptyList(),
            mode = "DYNAMIC",
        )

    private fun emptyResult(
        queryFen: String,
        mode: String = "STRUCTURAL",
    ): SimilarPositionsResult =
        SimilarPositionsResult(
            queryFen = queryFen,
            candidatesEvaluated = 0,
            shortlistedCandidatesCount = 0,
            engineCompletedCount = 0,
            dynamicSimilarityApplied = false,
            fallbackReason = null,
            queryStatus = null,
            queryAchievedDepth = 0,
            queryPrincipalVariations = emptyList(),
            results = emptyList(),
            mode = mode,
        )

    private fun qualifyCandidates(
        account: ChessAccount,
        filtered: List<RankedPositionMatch>,
        activeTurn: String,
        expectedColor: String,
        excludeGameId: UUID? = null,
    ): List<Pair<RankedPositionMatch, List<PositionOccurrence>>> {
        val occurrencesByPos = loadOccurrencesForPositions(account.id, filtered.map { it.document.positionId })
        return filtered.mapNotNull { match ->
            if (match.document.sideToMove != activeTurn) {
                return@mapNotNull null
            }
            val occs = occurrencesByPos[match.document.positionId].orEmpty()
            val qualifyingOccs =
                occs.filter { occ ->
                    (excludeGameId == null || occ.game.id != excludeGameId) &&
                        occ.playerColor.equals(expectedColor, ignoreCase = true) &&
                        occ.movePlayed.isNotBlank()
                }
            if (qualifyingOccs.isEmpty()) {
                null
            } else {
                match to qualifyingOccs
            }
        }
    }

    private fun getOrBuildIndex(account: ChessAccount): PositionInvertedIndex? {
        val docs = corpusProvider.loadPersonalPositions(account)
        if (docs.isEmpty()) return null

        return cache.getOrBuild(account.id) {
            val newIndex = PositionInvertedIndex()
            newIndex.index(docs)
            newIndex
        }
    }

    private fun loadOccurrencesForPositions(
        accountId: UUID,
        positionIds: List<UUID>,
    ): Map<UUID, List<PositionOccurrence>> {
        val occurrences = occurrenceRepository.findAllByChessAccountIdAndPositionIdIn(accountId, positionIds)
        return occurrences.groupBy { it.position.id }
    }

    private fun mapStructuralMatches(
        shortlistedMatches: List<Pair<RankedPositionMatch, List<PositionOccurrence>>>,
    ): List<SimilarPositionMatch> =
        shortlistedMatches.mapIndexed { index, (match, occs) ->
            SimilarPositionMatch(
                rank = index + 1,
                score = match.score,
                staticScore = match.score,
                dynamicScore = 0.0,
                positionId = match.document.positionId,
                fen = match.document.fen,
                canonicalFen = match.document.canonicalFen,
                searchStatus = null,
                achievedDepth = 0,
                principalVariations = emptyList(),
                occurrences = occs.map { mapOccurrence(it) },
            )
        }

    private fun mapOccurrence(occ: PositionOccurrence): SimilarOccurrenceDto {
        val game = occ.game
        val opponent =
            when (occ.playerColor.uppercase()) {
                "WHITE" -> game.blackUsername
                "BLACK" -> game.whiteUsername
                else -> null
            }

        val url = urlBuilder.buildExactPlyUrl(game.platformGameId, occ.plyNumber, game.timeControl)
        val resolvedResult =
            gameOutcomeNormalizer.resolvePerspectiveResult(
                game = game,
                authoritativeColor = occ.playerColor,
                accountUsername = occ.chessAccount.username,
            )

        return SimilarOccurrenceDto(
            id = occ.id,
            platformGameId = game.platformGameId,
            playedMove = occ.movePlayed,
            plyNumber = occ.plyNumber,
            playerColor = occ.playerColor,
            playedAt = game.playedAt,
            opponentUsername = opponent,
            timeControl = game.timeControl,
            gameResult = resolvedResult,
            chessComUrl = url,
        )
    }

    private fun <T> applyDiversityCap(
        candidates: List<Pair<T, List<PositionOccurrence>>>,
        limit: Int,
        maxPositionsPerGame: Int,
    ): List<Pair<T, List<PositionOccurrence>>> {
        if (maxPositionsPerGame <= 0) return candidates.take(limit)

        val gameCounts = mutableMapOf<UUID, Int>()
        val accepted = mutableListOf<Pair<T, List<PositionOccurrence>>>()

        for ((candidate, occurrences) in candidates) {
            val retained = filterEligibleOccurrences(occurrences, gameCounts, maxPositionsPerGame) ?: continue
            accepted.add(candidate to retained)
            recordGameCounts(retained, gameCounts)
            if (accepted.size >= limit) {
                break
            }
        }

        return accepted
    }

    private fun filterEligibleOccurrences(
        occurrences: List<PositionOccurrence>,
        gameCounts: Map<UUID, Int>,
        maxPositionsPerGame: Int,
    ): List<PositionOccurrence>? {
        if (occurrences.isEmpty()) return occurrences
        val eligible = occurrences.filter { (gameCounts[it.game.id] ?: 0) < maxPositionsPerGame }
        return eligible.ifEmpty { null }
    }

    private fun recordGameCounts(
        occurrences: List<PositionOccurrence>,
        gameCounts: MutableMap<UUID, Int>,
    ) {
        for (gameId in occurrences.map { it.game.id }.distinct()) {
            gameCounts[gameId] = (gameCounts[gameId] ?: 0) + 1
        }
    }

    /** Request defaults, clamping bounds, candidate budgets and engine limits for similarity search. */
    companion object {
        /** Default number of matches returned. */
        const val DEFAULT_LIMIT = 20

        /** Default per-game diversity cap: how many matches may draw occurrences from the same game. */
        const val DEFAULT_MAX_POSITIONS_PER_GAME = 1

        /**
         * Default structural retrieval weighting, in [0.0, 1.0]: the share of candidate-retrieval weight given
         * to pawn-structure tokens, with the rest going to piece tokens.
         */
        const val DEFAULT_ALPHA = 0.60

        /** Upper bound the requested limit is clamped to (lower bound 1). */
        const val MAX_LIMIT = 100

        /** Most structural candidates pulled from the static index before BM25 scoring. */
        const val MAX_CANDIDATES = 200

        /** Default dynamic candidate budget when `chess.similarity.dynamic.candidate-budget` is not bound. */
        const val MAX_ENGINE_SHORTLIST = 100

        /** Default requested engine depth in plies; dynamic mode raises it to at least [DYNAMIC_TARGET_DEPTH]. */
        const val DEFAULT_DEPTH = 8

        /** Default requested MultiPV; dynamic mode currently always searches a single line. */
        const val DEFAULT_MULTI_PV = 1

        /** Minimum engine depth in plies for dynamic-mode query and candidate searches. */
        const val DYNAMIC_TARGET_DEPTH = 16

        /** Watchdog timeout, in milliseconds, for the batched candidate continuation engine run. */
        const val BATCH_WATCHDOG_TIMEOUT_MS = 5000L
    }
}
