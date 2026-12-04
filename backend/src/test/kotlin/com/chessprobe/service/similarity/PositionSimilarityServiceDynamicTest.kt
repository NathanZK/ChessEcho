package com.chessprobe.service.similarity

import com.chessprobe.domain.ChessAccount
import com.chessprobe.domain.EngineAnalysis
import com.chessprobe.domain.MoveEvaluation
import com.chessprobe.domain.Position
import com.chessprobe.domain.SimilarityRetrievalMode
import com.chessprobe.domain.continuation.ContinuationResult
import com.chessprobe.domain.continuation.PrincipalVariation
import com.chessprobe.domain.continuation.SearchStatus
import com.chessprobe.repository.EngineAnalysisRepository
import com.chessprobe.repository.PositionOccurrenceRepository
import com.chessprobe.service.BatchContinuationResult
import com.chessprobe.service.GameOutcomeNormalizer
import com.chessprobe.service.PgnHeaderTagReader
import com.chessprobe.service.StockfishService
import com.chessprobe.similarity.DynamicTacticalScorer
import com.chessprobe.similarity.PositionDocument
import com.chessprobe.similarity.PositionSimilarityScorer
import com.chessprobe.similarity.RelationalPawnTokenExtractor
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.assertThrows
import org.mockito.Mockito.mock
import org.mockito.Mockito.verifyNoInteractions
import org.mockito.kotlin.any
import org.mockito.kotlin.anyOrNull
import org.mockito.kotlin.check
import org.mockito.kotlin.eq
import org.mockito.kotlin.never
import org.mockito.kotlin.times
import org.mockito.kotlin.verify
import org.mockito.kotlin.whenever
import java.util.UUID

class PositionSimilarityServiceDynamicTest {
    private val occurrenceRepository: PositionOccurrenceRepository = mock()
    private val corpusProvider: PersonalPositionCorpusProvider = mock()
    private val tokenExtractor = RelationalPawnTokenExtractor()
    private val scorer = PositionSimilarityScorer()
    private val urlBuilder = ChessComUrlBuilder()
    private val validator = FenPositionValidator()
    private val cache = PositionSimilarityCache()
    private val stockfishService: StockfishService = mock()
    private val concurrencyManager = SimilarityConcurrencyManager(maxConcurrentSessions = 2)
    private val dynamicScorer = DynamicTacticalScorer()
    private val gameOutcomeNormalizer = GameOutcomeNormalizer(PgnHeaderTagReader())
    private val dynamicCache = DynamicSimilarityCache()
    private val personalDynamicCorpusProvider: PersonalDynamicCorpusProvider = mock()
    private val engineAnalysisRepository: EngineAnalysisRepository = mock()
    private val queryResolver: DynamicQueryResolver = mock()

    private fun queryResolves(
        fen: String,
        move: String,
    ) {
        val tokens = dynamicScorer.extractDynamicTokens(fen, listOf(move))
        whenever(queryResolver.resolve(fen)).thenReturn(QueryTokens(tokens, listOf(move), 10, QueryTokensSource.STORED))
    }

    /** An analysis of position [posId] in which each of [losses]' moves lost that many pawns (`null`: not evaluated). */
    private fun analysis(
        posId: UUID,
        vararg losses: Pair<String, Double?>,
        depth: Int = 10,
        bestMove: String? = null,
    ): EngineAnalysis {
        val analysis =
            EngineAnalysis(position = Position(id = posId, fen = candidateFen1, hash = "hash-$posId"), depth = depth, bestMove = bestMove)
        losses.forEach { (move, loss) ->
            if (loss != null) analysis.moveEvaluations.add(MoveEvaluation(engineAnalysis = analysis, move = move, evalLossFromBest = loss))
        }
        return analysis
    }

    private fun analyses(vararg analyses: EngineAnalysis) {
        whenever(engineAnalysisRepository.findByPositionIdInWithMoveEvaluations(any())).thenReturn(analyses.toList())
    }

    @Test
    fun `dynamic matches keep only the times the move was an inaccuracy or worse`() {
        val posId = UUID.randomUUID()
        queryResolves(queryFen, "e2e4")
        whenever(personalDynamicCorpusProvider.loadPersonalDynamicPositions(account)).thenReturn(
            listOf(
                PositionDocument(
                    positionId = posId,
                    fen = candidateFen1,
                    canonicalFen = PositionDocument.canonicalizeFen(candidateFen1),
                    sideToMove = "w",
                    terms = dynamicScorer.extractDynamicTokens(queryFen, listOf("e2e4")),
                ),
            ),
        )
        val occurrences =
            listOf("best", "small", "unevaluated", "inaccuracy", "blunder").map { move ->
                createTestOccurrence(account, createTestGame(account), posId, candidateFen1, "WHITE", move, 1)
            }
        whenever(occurrenceRepository.findAllByChessAccountIdAndPositionIdIn(eq(account.id), any())).thenReturn(occurrences)
        analyses(analysis(posId, "best" to 0.0, "small" to 0.29, "unevaluated" to null, "inaccuracy" to 0.30, "blunder" to 2.0))

        val result = service.findSimilarPositions(queryFen = queryFen, account = account, mode = SimilarityRetrievalMode.DYNAMIC)

        assertEquals(
            listOf("inaccuracy", "blunder"),
            result.results
                .single()
                .occurrences
                .map { it.playedMove },
        )
        assertEquals(5, result.results.single().timesReached, "every time the position was reached, not only the mistakes")
    }

    @Test
    fun `an analysis read that fails is an error, not an empty result`() {
        val posId = UUID.randomUUID()
        queryResolves(queryFen, "e2e4")
        whenever(personalDynamicCorpusProvider.loadPersonalDynamicPositions(account)).thenReturn(
            listOf(
                PositionDocument(
                    positionId = posId,
                    fen = candidateFen1,
                    canonicalFen = PositionDocument.canonicalizeFen(candidateFen1),
                    sideToMove = "w",
                    terms = dynamicScorer.extractDynamicTokens(queryFen, listOf("e2e4")),
                ),
            ),
        )
        whenever(engineAnalysisRepository.findByPositionIdInWithMoveEvaluations(any())).thenThrow(IllegalStateException("db down"))

        assertThrows<IllegalStateException> {
            service.findSimilarPositions(queryFen = queryFen, account = account, mode = SimilarityRetrievalMode.DYNAMIC)
        }
    }

    private fun queryFails(reason: String) {
        whenever(queryResolver.resolve(queryFen)).thenReturn(QueryTokens(fallbackReason = reason))
    }

    private lateinit var service: PositionSimilarityService

    private val account = ChessAccount(id = UUID.randomUUID(), platform = "CHESS_COM", username = "testplayer")

    private val queryFen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"
    private val candidateFen1 = "rnbqkbnr/pp1ppppp/8/2p5/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2"

    @BeforeEach
    fun setUp() {
        // By default every move these tests play is a recorded mistake, with no cached best line.
        whenever(engineAnalysisRepository.findByPositionIdInWithMoveEvaluations(any())).thenAnswer { invocation ->
            invocation.getArgument<Collection<UUID>>(0).map { analysis(it, "e4" to 1.0, "c5" to 1.0, "e6" to 1.0) }
        }
        whenever(stockfishService.batchResolveContinuations(any(), any(), any(), anyOrNull())).thenAnswer { invocation ->
            val candsArg = invocation.getArgument<List<Pair<UUID, String>>>(1)
            BatchContinuationResult(
                queryResult =
                    ContinuationResult(
                        status = SearchStatus.COMPLETED,
                        achievedDepth = 16,
                        principalVariations = listOf(PrincipalVariation(1, listOf("g1f3"), 16)),
                    ),
                candidateResults =
                    candsArg.associate { (id, _) ->
                        id to
                            ContinuationResult(
                                status = SearchStatus.COMPLETED,
                                achievedDepth = 16,
                                principalVariations = listOf(PrincipalVariation(1, listOf("g1f3"), 16)),
                            )
                    },
                fallbackReason = null,
                shortlistedCount = candsArg.size,
                engineAttemptedCount = candsArg.size,
                engineCompletedCount = candsArg.size,
            )
        }

        service =
            PositionSimilarityService(
                corpusProvider = corpusProvider,
                occurrenceRepository = occurrenceRepository,
                tokenExtractor = tokenExtractor,
                scorer = scorer,
                urlBuilder = urlBuilder,
                validator = validator,
                cache = cache,
                stockfishService = stockfishService,
                concurrencyManager = concurrencyManager,
                dynamicScorer = dynamicScorer,
                gameOutcomeNormalizer = gameOutcomeNormalizer,
                dynamicCache = dynamicCache,
                personalDynamicCorpusProvider = personalDynamicCorpusProvider,
                engineAnalysisRepository = engineAnalysisRepository,
                queryResolver = queryResolver,
            )
    }

    @Test
    fun `dynamic mode takes the query tokens from the resolver, retrieves from DynamicSimilarityCache and qualifies candidates`() {
        val posId = UUID.randomUUID()
        val dynTokens = dynamicScorer.extractDynamicTokens(queryFen, listOf("g1f3"))
        val dynDoc =
            PositionDocument(
                positionId = posId,
                fen = candidateFen1,
                canonicalFen = PositionDocument.canonicalizeFen(candidateFen1),
                sideToMove = "w",
                terms = dynTokens,
            )
        whenever(personalDynamicCorpusProvider.loadPersonalDynamicPositions(account))
            .thenReturn(listOf(dynDoc))

        queryResolves(queryFen, "g1f3")

        val game = createTestGame(account)
        val occ = createTestOccurrence(account, game, posId, candidateFen1, playerColor = "WHITE", movePlayed = "e4", plyNumber = 1)
        whenever(occurrenceRepository.findAllByChessAccountIdAndPositionIdIn(eq(account.id), any()))
            .thenReturn(listOf(occ))

        val result =
            service.findSimilarPositions(
                queryFen = queryFen,
                account = account,
                mode = SimilarityRetrievalMode.DYNAMIC,
            )

        assertEquals("DYNAMIC", result.mode)
        assertTrue(result.dynamicSimilarityApplied)
        assertEquals(1, result.results.size)
        assertEquals(posId, result.results[0].positionId)
        assertEquals(1, result.results[0].rank)
        assertTrue(result.results[0].dynamicScore > 0.0)
        verify(queryResolver).resolve(queryFen)
        verify(personalDynamicCorpusProvider).loadPersonalDynamicPositions(account)
    }

    @Test
    fun `dynamic mode candidate qualification filters out mismatched playerColor`() {
        val posId1 = UUID.randomUUID()
        val dynTokens = dynamicScorer.extractDynamicTokens(queryFen, listOf("e2e4"))
        val dynDoc1 =
            PositionDocument(
                positionId = posId1,
                fen = candidateFen1,
                canonicalFen = PositionDocument.canonicalizeFen(candidateFen1),
                sideToMove = "w",
                terms = dynTokens,
            )
        whenever(personalDynamicCorpusProvider.loadPersonalDynamicPositions(account))
            .thenReturn(listOf(dynDoc1))

        queryResolves(queryFen, "e2e4")

        val game = createTestGame(account)
        val occ1 = createTestOccurrence(account, game, posId1, candidateFen1, playerColor = "BLACK", movePlayed = "c5", plyNumber = 3)
        whenever(occurrenceRepository.findAllByChessAccountIdAndPositionIdIn(eq(account.id), any()))
            .thenReturn(listOf(occ1))

        val result =
            service.findSimilarPositions(
                queryFen = queryFen,
                account = account,
                mode = SimilarityRetrievalMode.DYNAMIC,
            )

        assertEquals("DYNAMIC", result.mode)
        assertTrue(result.results.isEmpty(), "Mismatched playerColor must be filtered out in dynamic mode")
    }

    @Test
    fun `dynamic mode candidate qualification filters out positions without occurrences`() {
        val posId1 = UUID.randomUUID()
        val dynTokens = dynamicScorer.extractDynamicTokens(queryFen, listOf("e2e4"))
        val dynDoc1 =
            PositionDocument(
                positionId = posId1,
                fen = candidateFen1,
                canonicalFen = PositionDocument.canonicalizeFen(candidateFen1),
                sideToMove = "w",
                terms = dynTokens,
            )
        whenever(personalDynamicCorpusProvider.loadPersonalDynamicPositions(account))
            .thenReturn(listOf(dynDoc1))

        queryResolves(queryFen, "e2e4")

        whenever(occurrenceRepository.findAllByChessAccountIdAndPositionIdIn(eq(account.id), any()))
            .thenReturn(emptyList())

        val result =
            service.findSimilarPositions(
                queryFen = queryFen,
                account = account,
                mode = SimilarityRetrievalMode.DYNAMIC,
            )

        assertEquals("DYNAMIC", result.mode)
        assertTrue(result.results.isEmpty(), "Candidates without occurrences must be filtered out")
    }

    @Test
    fun `dynamic mode engine failure returns clean fallbackReason without running structural search`() {
        queryFails("ENGINE_FAILED")

        val result =
            service.findSimilarPositions(
                queryFen = queryFen,
                account = account,
                mode = SimilarityRetrievalMode.DYNAMIC,
            )

        assertEquals("DYNAMIC", result.mode)
        assertTrue(result.dynamicSimilarityApplied)
        assertEquals("ENGINE_FAILED", result.fallbackReason)
        assertEquals(SearchStatus.FAILED, result.queryStatus)
        assertTrue(result.results.isEmpty())
        verifyNoInteractions(corpusProvider)
    }

    @Test
    fun `dynamic mode with no permit for the query returns the reason without reading the corpus`() {
        queryFails("CAPACITY_EXCEEDED")

        val result = service.findSimilarPositions(queryFen = queryFen, account = account, mode = SimilarityRetrievalMode.DYNAMIC)

        assertEquals("CAPACITY_EXCEEDED", result.fallbackReason)
        assertTrue(result.results.isEmpty())
        verifyNoInteractions(stockfishService)
        verifyNoInteractions(corpusProvider)
    }

    @Test
    fun `dynamic mode cache-first resolution bypasses stockfish batch for candidates present in engineAnalysisRepository with depth 16`() {
        val posId = UUID.randomUUID()
        val dynTokens = dynamicScorer.extractDynamicTokens(queryFen, listOf("e2e4"))
        val dynDoc =
            PositionDocument(
                positionId = posId,
                fen = candidateFen1,
                canonicalFen = PositionDocument.canonicalizeFen(candidateFen1),
                sideToMove = "w",
                terms = dynTokens,
            )
        whenever(personalDynamicCorpusProvider.loadPersonalDynamicPositions(account))
            .thenReturn(listOf(dynDoc))

        queryResolves(queryFen, "e2e4")

        val game = createTestGame(account)
        val occ = createTestOccurrence(account, game, posId, candidateFen1, playerColor = "WHITE", movePlayed = "e4", plyNumber = 1)
        whenever(occurrenceRepository.findAllByChessAccountIdAndPositionIdIn(eq(account.id), any()))
            .thenReturn(listOf(occ))

        analyses(analysis(posId, "e4" to 1.0, depth = 16, bestMove = "g1f3"))

        val result =
            service.findSimilarPositions(
                queryFen = queryFen,
                account = account,
                mode = SimilarityRetrievalMode.DYNAMIC,
            )

        assertEquals("DYNAMIC", result.mode)
        assertEquals(1, result.results.size)
        assertEquals(16, result.results[0].achievedDepth)
        assertEquals(SearchStatus.COMPLETED, result.results[0].searchStatus)
        verify(stockfishService, never()).batchResolveContinuations(any(), any(), any(), anyOrNull())
    }

    @Test
    fun `dynamic mode reanalyzes uncached candidate at depth 16 via stockfish batch`() {
        val posId = UUID.randomUUID()
        val dynTokens = dynamicScorer.extractDynamicTokens(queryFen, listOf("e2e4"))
        val dynDoc =
            PositionDocument(
                positionId = posId,
                fen = candidateFen1,
                canonicalFen = PositionDocument.canonicalizeFen(candidateFen1),
                sideToMove = "w",
                terms = dynTokens,
            )
        whenever(personalDynamicCorpusProvider.loadPersonalDynamicPositions(account))
            .thenReturn(listOf(dynDoc))

        queryResolves(queryFen, "e2e4")

        val game = createTestGame(account)
        val occ = createTestOccurrence(account, game, posId, candidateFen1, playerColor = "WHITE", movePlayed = "e4", plyNumber = 1)
        whenever(occurrenceRepository.findAllByChessAccountIdAndPositionIdIn(eq(account.id), any()))
            .thenReturn(listOf(occ))

        whenever(stockfishService.batchResolveContinuations(eq(queryFen), any(), any(), anyOrNull())).thenReturn(
            BatchContinuationResult(
                queryResult = ContinuationResult(SearchStatus.COMPLETED, 16, listOf(PrincipalVariation(1, listOf("e2e4"), 16))),
                candidateResults =
                    mapOf(
                        posId to ContinuationResult(SearchStatus.COMPLETED, 16, listOf(PrincipalVariation(1, listOf("g1f3"), 16))),
                    ),
                fallbackReason = null,
                shortlistedCount = 1,
                engineAttemptedCount = 1,
                engineCompletedCount = 1,
            ),
        )

        val result =
            service.findSimilarPositions(
                queryFen = queryFen,
                account = account,
                mode = SimilarityRetrievalMode.DYNAMIC,
            )

        assertEquals("DYNAMIC", result.mode)
        assertEquals(1, result.results.size)
        assertEquals(16, result.results[0].achievedDepth)
        verify(stockfishService).batchResolveContinuations(eq(queryFen), eq(listOf(posId to dynDoc.canonicalFen)), any(), anyOrNull())
    }

    @Test
    fun `dynamic mode evaluates query FEN at most once by forwarding pre-resolved query continuation to batchResolveContinuations`() {
        val posId = UUID.randomUUID()
        val dynTokens = dynamicScorer.extractDynamicTokens(queryFen, listOf("e2e4"))
        val dynDoc =
            PositionDocument(
                positionId = posId,
                fen = candidateFen1,
                canonicalFen = PositionDocument.canonicalizeFen(candidateFen1),
                sideToMove = "w",
                terms = dynTokens,
            )
        whenever(personalDynamicCorpusProvider.loadPersonalDynamicPositions(account))
            .thenReturn(listOf(dynDoc))

        queryResolves(queryFen, "e2e4")

        val game = createTestGame(account)
        val occ = createTestOccurrence(account, game, posId, candidateFen1, playerColor = "WHITE", movePlayed = "e4", plyNumber = 1)
        whenever(occurrenceRepository.findAllByChessAccountIdAndPositionIdIn(eq(account.id), any()))
            .thenReturn(listOf(occ))

        service.findSimilarPositions(
            queryFen = queryFen,
            account = account,
            mode = SimilarityRetrievalMode.DYNAMIC,
        )

        verify(queryResolver, times(1)).resolve(queryFen)
        verify(stockfishService).batchResolveContinuations(
            eq(queryFen),
            eq(listOf(posId to dynDoc.canonicalFen)),
            any(),
            check { continuation ->
                assertEquals(SearchStatus.COMPLETED, continuation?.status)
                assertEquals(10, continuation?.achievedDepth)
                assertEquals(listOf("e2e4"), continuation?.principalVariations?.firstOrNull()?.moves)
            },
        )
    }

    @Test
    fun `dynamic mode batch timeout falls back cleanly to stage 1 candidates directly`() {
        val posId = UUID.randomUUID()
        val dynTokens = dynamicScorer.extractDynamicTokens(queryFen, listOf("e2e4"))
        val dynDoc =
            PositionDocument(
                positionId = posId,
                fen = candidateFen1,
                canonicalFen = PositionDocument.canonicalizeFen(candidateFen1),
                sideToMove = "w",
                terms = dynTokens,
            )
        whenever(personalDynamicCorpusProvider.loadPersonalDynamicPositions(account))
            .thenReturn(listOf(dynDoc))

        queryResolves(queryFen, "e2e4")

        val game = createTestGame(account)
        val occ = createTestOccurrence(account, game, posId, candidateFen1, playerColor = "WHITE", movePlayed = "e4", plyNumber = 1)
        whenever(occurrenceRepository.findAllByChessAccountIdAndPositionIdIn(eq(account.id), any()))
            .thenReturn(listOf(occ))

        whenever(stockfishService.batchResolveContinuations(eq(queryFen), any(), any(), anyOrNull())).thenReturn(
            BatchContinuationResult(
                queryResult = ContinuationResult(SearchStatus.INTERRUPTED, 0, emptyList()),
                candidateResults = emptyMap(),
                fallbackReason = "TIMEOUT",
                shortlistedCount = 1,
                engineAttemptedCount = 1,
                engineCompletedCount = 0,
            ),
        )

        val result =
            service.findSimilarPositions(
                queryFen = queryFen,
                account = account,
                mode = SimilarityRetrievalMode.DYNAMIC,
            )

        assertEquals("DYNAMIC", result.mode)
        assertEquals("TIMEOUT", result.fallbackReason)
        assertEquals(SearchStatus.INTERRUPTED, result.queryStatus)
        assertEquals(1, result.results.size)
        assertEquals(10, result.results[0].achievedDepth)
        assertEquals(SearchStatus.INTERRUPTED, result.results[0].searchStatus)
    }

    @Test
    fun `dynamic similarity retrieval handles SAN candidate moves via fallback without throwing`() {
        val testFen = "rnbqkbnr/ppp1pppp/8/3p4/2PP4/8/PP2PPPP/RNBQKBNR b KQkq c3 0 2"
        val posId = UUID.randomUUID()
        val dynDoc =
            PositionDocument(
                positionId = posId,
                fen = candidateFen1,
                canonicalFen = PositionDocument.canonicalizeFen(candidateFen1),
                sideToMove = "b",
                terms = mapOf("!-p" to 1.0),
            )
        whenever(personalDynamicCorpusProvider.loadPersonalDynamicPositions(account))
            .thenReturn(listOf(dynDoc))

        queryResolves(testFen, "e6")

        val game = createTestGame(account)
        val occ = createTestOccurrence(account, game, posId, candidateFen1, playerColor = "BLACK", movePlayed = "e6", plyNumber = 2)
        whenever(occurrenceRepository.findAllByChessAccountIdAndPositionIdIn(eq(account.id), any()))
            .thenReturn(listOf(occ))

        whenever(stockfishService.batchResolveContinuations(eq(testFen), any(), any(), anyOrNull())).thenReturn(
            BatchContinuationResult(
                queryResult =
                    ContinuationResult(
                        status = SearchStatus.COMPLETED,
                        achievedDepth = 16,
                        principalVariations = listOf(PrincipalVariation(1, listOf("e6"), 16)),
                    ),
                candidateResults =
                    mapOf(
                        posId to
                            ContinuationResult(
                                status = SearchStatus.COMPLETED,
                                achievedDepth = 16,
                                principalVariations = listOf(PrincipalVariation(1, listOf("e6"), 16)),
                            ),
                    ),
                fallbackReason = null,
                shortlistedCount = 1,
                engineAttemptedCount = 1,
                engineCompletedCount = 1,
            ),
        )

        val result =
            service.findSimilarPositions(
                queryFen = testFen,
                account = account,
                mode = SimilarityRetrievalMode.DYNAMIC,
            )

        assertEquals("DYNAMIC", result.mode)
        assertTrue(result.dynamicSimilarityApplied)
        assertEquals(SearchStatus.COMPLETED, result.queryStatus)
    }

    @Test
    fun `dynamic similarity retrieval results are identical regardless of alpha parameter value`() {
        val posId = UUID.randomUUID()
        val dynTokens = dynamicScorer.extractDynamicTokens(queryFen, listOf("g1f3"))
        val dynDoc =
            PositionDocument(
                positionId = posId,
                fen = candidateFen1,
                canonicalFen = PositionDocument.canonicalizeFen(candidateFen1),
                sideToMove = "w",
                terms = dynTokens,
            )

        whenever(personalDynamicCorpusProvider.loadPersonalDynamicPositions(account))
            .thenReturn(listOf(dynDoc))

        queryResolves(queryFen, "g1f3")

        val game = createTestGame(account)
        val occ = createTestOccurrence(account, game, posId, candidateFen1, playerColor = "WHITE", movePlayed = "e4", plyNumber = 1)
        whenever(occurrenceRepository.findAllByChessAccountIdAndPositionIdIn(eq(account.id), any()))
            .thenReturn(listOf(occ))

        val resultAlpha0 =
            service.findSimilarPositions(
                queryFen = queryFen,
                account = account,
                mode = SimilarityRetrievalMode.DYNAMIC,
                alpha = 0.0,
            )

        val resultAlpha1 =
            service.findSimilarPositions(
                queryFen = queryFen,
                account = account,
                mode = SimilarityRetrievalMode.DYNAMIC,
                alpha = 1.0,
            )

        assertEquals(resultAlpha0.results.size, resultAlpha1.results.size)
        assertEquals(resultAlpha0.results[0].positionId, resultAlpha1.results[0].positionId)
        assertEquals(resultAlpha0.results[0].dynamicScore, resultAlpha1.results[0].dynamicScore)
        assertEquals(resultAlpha0.results[0].score, resultAlpha1.results[0].score)
    }
}
