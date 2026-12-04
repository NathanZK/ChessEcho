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
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test
import org.mockito.Mockito.mock
import org.mockito.kotlin.any
import org.mockito.kotlin.anyOrNull
import org.mockito.kotlin.eq
import org.mockito.kotlin.times
import org.mockito.kotlin.verify
import org.mockito.kotlin.whenever
import java.util.UUID

/** #908: a dynamic search reports preparation progress and caches its index only once the corpus has settled. */
class PositionSimilarityServicePreparationTest {
    private val concurrencyManager = SimilarityConcurrencyManager(maxConcurrentSessions = 1)
    private val personalDynamicCorpusProvider: PersonalDynamicCorpusProvider = mock()
    private val preparationService: SimilarityPreparationService = mock()
    private val stockfishService: StockfishService = mock()
    private val occurrenceRepository: PositionOccurrenceRepository = mock()
    private val dynamicScorer = DynamicTacticalScorer()
    private val queryResolver: DynamicQueryResolver = mock()
    private val engineAnalysisRepository: EngineAnalysisRepository = mock()
    private val account = ChessAccount(id = UUID.randomUUID(), platform = "CHESS_COM", username = "testplayer")
    private val queryFen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"

    private lateinit var service: PositionSimilarityService

    @BeforeEach
    fun setUp() {
        val tokens = dynamicScorer.extractDynamicTokens(queryFen, listOf("g1f3"))
        whenever(queryResolver.resolve(queryFen)).thenReturn(QueryTokens(tokens, listOf("g1f3"), 10, QueryTokensSource.STORED))
        service =
            PositionSimilarityService(
                corpusProvider = mock(),
                occurrenceRepository = occurrenceRepository,
                tokenExtractor = RelationalPawnTokenExtractor(),
                scorer = PositionSimilarityScorer(),
                urlBuilder = ChessComUrlBuilder(),
                validator = FenPositionValidator(),
                cache = PositionSimilarityCache(),
                stockfishService = stockfishService,
                concurrencyManager = concurrencyManager,
                dynamicScorer = dynamicScorer,
                gameOutcomeNormalizer = GameOutcomeNormalizer(PgnHeaderTagReader()),
                dynamicCache = DynamicSimilarityCache(),
                personalDynamicCorpusProvider = personalDynamicCorpusProvider,
                engineAnalysisRepository = engineAnalysisRepository,
                queryResolver = queryResolver,
                preparationService = preparationService,
            )
    }

    private fun search() = service.findSimilarPositions(queryFen = queryFen, account = account, mode = SimilarityRetrievalMode.DYNAMIC)

    @Test
    fun `a search during preparation reports the progress and does not cache the partial corpus`() {
        val running = PreparationProgress(PreparationState.RUNNING, 1, 3)
        whenever(preparationService.progress(account.id)).thenReturn(running)

        assertEquals(running, search().preparation)
        search()

        verify(personalDynamicCorpusProvider, times(2)).loadPersonalDynamicPositions(account)
    }

    @Test
    fun `a search during preparation returns the matches of the prepared positions and says it is partial`() {
        val candidateFen = "rnbqkbnr/pp1ppppp/8/2p5/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2"
        val preparedId = UUID.randomUUID()
        val tokens = dynamicScorer.extractDynamicTokens(queryFen, listOf("g1f3"))
        whenever(personalDynamicCorpusProvider.loadPersonalDynamicPositions(account)).thenReturn(
            listOf(
                PositionDocument(
                    preparedId,
                    candidateFen,
                    PositionDocument.canonicalizeFen(candidateFen),
                    sideToMove = "w",
                    terms = tokens,
                ),
            ),
        )
        whenever(occurrenceRepository.findAllByChessAccountIdAndPositionIdIn(eq(account.id), any())).thenReturn(
            listOf(
                createTestOccurrence(
                    account,
                    createTestGame(account),
                    preparedId,
                    candidateFen,
                    playerColor = "WHITE",
                    movePlayed = "e4",
                    plyNumber = 1,
                ),
            ),
        )
        whenever(stockfishService.batchResolveContinuations(any(), any(), any(), anyOrNull())).thenAnswer { inv ->
            val candidates = inv.getArgument<List<Pair<UUID, String>>>(1)
            val line = ContinuationResult(SearchStatus.COMPLETED, 16, listOf(PrincipalVariation(1, listOf("g1f3"), 16)))
            BatchContinuationResult(
                line,
                candidates.associate { (id, _) ->
                    id to line
                },
                null,
                candidates.size,
                candidates.size,
                candidates.size,
            )
        }
        val analysis = EngineAnalysis(position = Position(id = preparedId, fen = candidateFen, hash = "h"), depth = 10, bestMove = null)
        analysis.moveEvaluations.add(MoveEvaluation(engineAnalysis = analysis, move = "e4", evalLossFromBest = 1.0))
        whenever(engineAnalysisRepository.findByPositionIdInWithMoveEvaluations(any())).thenReturn(listOf(analysis))
        val running = PreparationProgress(PreparationState.RUNNING, 1, 2)
        whenever(preparationService.progress(account.id)).thenReturn(running)

        val result = search()

        assertEquals(listOf(preparedId), result.results.map { it.positionId })
        assertEquals(running, result.preparation)
    }

    @Test
    fun `a failing progress read does not fail the search and nothing is cached`() {
        whenever(preparationService.progress(account.id)).thenThrow(IllegalStateException("db down"))

        assertNull(search().preparation)
        search()

        verify(personalDynamicCorpusProvider, times(2)).loadPersonalDynamicPositions(account)
    }

    @Test
    fun `a search over a settled corpus reports READY and reuses the cached index`() {
        val ready = PreparationProgress(PreparationState.READY, 3, 3)
        whenever(preparationService.progress(account.id)).thenReturn(ready)

        assertEquals(ready, search().preparation)
        search()

        verify(personalDynamicCorpusProvider, times(1)).loadPersonalDynamicPositions(account)
    }

    @Test
    fun `a partly failed corpus is settled and cached too`() {
        whenever(preparationService.progress(account.id)).thenReturn(PreparationProgress(PreparationState.PARTLY_FAILED, 2, 3))

        search()
        search()

        verify(personalDynamicCorpusProvider, times(1)).loadPersonalDynamicPositions(account)
    }

    @Test
    fun `structural searches and the capacity fallback carry no preparation`() {
        whenever(preparationService.progress(account.id)).thenReturn(PreparationProgress(PreparationState.READY, 0, 0))

        assertNull(
            service.findSimilarPositions(queryFen = queryFen, account = account, mode = SimilarityRetrievalMode.STRUCTURAL).preparation,
        )

        whenever(queryResolver.resolve(queryFen)).thenReturn(QueryTokens(fallbackReason = "CAPACITY_EXCEEDED"))
        val busy = search()
        assertEquals("CAPACITY_EXCEEDED", busy.fallbackReason)
        assertNull(busy.preparation)
    }
}
