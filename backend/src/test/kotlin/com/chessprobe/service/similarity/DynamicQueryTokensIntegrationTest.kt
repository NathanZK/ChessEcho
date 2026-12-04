package com.chessprobe.service.similarity

import com.chessprobe.domain.ChessAccount
import com.chessprobe.domain.EngineAnalysis
import com.chessprobe.domain.MoveEvaluation
import com.chessprobe.domain.Position
import com.chessprobe.domain.SimilarityRetrievalMode
import com.chessprobe.domain.clustering.PositionContinuationArtifact
import com.chessprobe.domain.clustering.PositionContinuationStatus
import com.chessprobe.domain.clustering.TacticalResolutionStatus
import com.chessprobe.domain.continuation.ContinuationResult
import com.chessprobe.domain.continuation.PrincipalVariation
import com.chessprobe.domain.continuation.SearchStatus
import com.chessprobe.domain.continuation.TerminationReason
import com.chessprobe.repository.EngineAnalysisRepository
import com.chessprobe.service.BatchContinuationResult
import com.chessprobe.service.FullPvAnalysisResult
import com.chessprobe.service.GameOutcomeNormalizer
import com.chessprobe.service.PvContinuationResult
import com.chessprobe.service.QuiescenceOptions
import com.chessprobe.service.StockfishService
import com.chessprobe.service.clustering.DynamicContinuationCoordinator
import com.chessprobe.similarity.DynamicTacticalScorer
import com.chessprobe.similarity.PositionSimilarityScorer
import com.chessprobe.similarity.PositionTokenExtractor
import com.chessprobe.testsupport.AbstractContinuationPreparationTest
import com.chessprobe.testsupport.WeaknessTestFixtures
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test
import org.junit.jupiter.params.ParameterizedTest
import org.junit.jupiter.params.provider.EnumSource
import org.mockito.kotlin.any
import org.mockito.kotlin.anyOrNull
import org.mockito.kotlin.mock
import org.mockito.kotlin.never
import org.mockito.kotlin.times
import org.mockito.kotlin.verify
import org.mockito.kotlin.whenever
import org.springframework.beans.factory.annotation.Autowired
import java.time.Instant
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/** #907: where a dynamic search gets its query position's tokens, against real PostgreSQL with the engine mocked. */
class DynamicQueryTokensIntegrationTest : AbstractContinuationPreparationTest() {
    @Autowired private lateinit var corpusProvider: PersonalPositionCorpusProvider

    @Autowired private lateinit var tokenExtractor: PositionTokenExtractor

    @Autowired private lateinit var scorer: PositionSimilarityScorer

    @Autowired private lateinit var gameOutcomeNormalizer: GameOutcomeNormalizer

    @Autowired private lateinit var engineAnalysisRepository: EngineAnalysisRepository

    private val stockfish: StockfishService = mock()
    private val permits = SimilarityConcurrencyManager(maxConcurrentSessions = 2)
    private val dynamicScorer = DynamicTacticalScorer()
    private val validator = FenPositionValidator()
    private val createdHashes = mutableListOf<String>()

    private lateinit var coordinator: DynamicContinuationCoordinator

    private val queryFen = "4k3/8/8/8/8/8/6P1/R3K3 w - - 0 1"
    private val line = listOf("a1a8", "e8e7")

    @BeforeEach
    fun setUpCoordinator() {
        // A digest of its own keeps this configuration invisible to every other context's background worker, and
        // destroy() stops this coordinator's worker: only the search under test touches the rows.
        val digest = "query-tokens-" + UUID.randomUUID()
        coordinator =
            DynamicContinuationCoordinator(
                artifactRepository = artifactRepository,
                positionRepository = positionRepository,
                stockfishService = stockfish,
                properties = com.chessprobe.config.PositionClusteringProperties(),
                transactionTemplate = transactionTemplate,
                engineDigestProvider = { digest },
            )
        coordinator.destroy()
        engineReturns(line)
        whenever(stockfish.batchResolveContinuations(any(), any(), any(), anyOrNull())).thenAnswer { invocation ->
            val candidates = invocation.getArgument<List<Pair<UUID, String>>>(1)
            BatchContinuationResult(
                queryResult = ContinuationResult(SearchStatus.COMPLETED, 10, emptyList()),
                candidateResults = candidates.associate { (id, _) -> id to ContinuationResult(SearchStatus.FAILED, 0, emptyList()) },
                fallbackReason = null,
                shortlistedCount = candidates.size,
                engineAttemptedCount = candidates.size,
                engineCompletedCount = candidates.size,
            )
        }
    }

    @AfterEach
    fun cleanUpQueryRows() {
        jdbcTemplate.update("DELETE FROM position_continuation_artifact WHERE config_hash = ?", coordinator.defaultConfigHash)
        createdHashes.forEach { hash ->
            jdbcTemplate.update(
                "DELETE FROM position WHERE hash = ? AND id NOT IN (SELECT position_id FROM position_occurrence)",
                hash,
            )
        }
    }

    private fun engineReturns(
        moves: List<String>,
        reason: TerminationReason = TerminationReason.QUIET_STOP,
    ) {
        whenever(stockfish.analyzeFullPv(any(), any(), any(), anyOrNull(), any())).thenReturn(FullPvAnalysisResult(10, moves))
        whenever(stockfish.resolveForcingPvContinuation(any(), any<QuiescenceOptions>())).thenAnswer { invocation ->
            val fen = invocation.getArgument<String>(0)
            PvContinuationResult(fen, fen, emptyList(), emptyList(), null, 0, false, reason)
        }
    }

    private fun engineSearches(count: Int) = verify(stockfish, times(count)).analyzeFullPv(any(), any(), any(), anyOrNull(), any())

    private fun corpus() =
        JpaPersonalDynamicCorpusProvider(occurrenceRepository, artifactRepository, dynamicScorer, coordinator.defaultConfigHash)

    private fun resolver(scorerForTokens: DynamicTacticalScorer = dynamicScorer) =
        DynamicQueryResolver(
            positionRepository = positionRepository,
            artifactRepository = artifactRepository,
            coordinator = coordinator,
            dynamicScorer = scorerForTokens,
            concurrencyManager = permits,
            validator = validator,
            transactionTemplate = transactionTemplate,
        )

    private fun service(scorerForTokens: DynamicTacticalScorer = dynamicScorer): PositionSimilarityService {
        val provider = corpus()
        val resolver = resolver(scorerForTokens)
        return PositionSimilarityService(
            corpusProvider = corpusProvider,
            occurrenceRepository = occurrenceRepository,
            tokenExtractor = tokenExtractor,
            scorer = scorer,
            urlBuilder = ChessComUrlBuilder(),
            validator = validator,
            cache = PositionSimilarityCache(),
            stockfishService = stockfish,
            concurrencyManager = permits,
            dynamicScorer = dynamicScorer,
            gameOutcomeNormalizer = gameOutcomeNormalizer,
            dynamicCache = DynamicSimilarityCache(),
            personalDynamicCorpusProvider = provider,
            engineAnalysisRepository = engineAnalysisRepository,
            queryResolver = resolver,
        )
    }

    private fun search(
        account: ChessAccount,
        fen: String = queryFen,
        with: PositionSimilarityService = service(),
    ) = with.findSimilarPositions(queryFen = fen, account = account, mode = SimilarityRetrievalMode.DYNAMIC)

    private fun stored(
        position: Position,
        resolution: TacticalResolutionStatus? = TacticalResolutionStatus.RESOLVED_QUIET,
        status: PositionContinuationStatus = PositionContinuationStatus.COMPLETED,
        moves: String? = line.joinToString(" "),
        hash: String = coordinator.defaultConfigHash,
        retryCount: Int = 0,
        leaseExpiresAt: Instant? = null,
    ) = artifactRepository.save(
        PositionContinuationArtifact(
            positionId = position.id,
            configHash = hash,
            status = status,
            resolutionStatus = resolution,
            achievedDepth = 10,
            resolvedMoves = moves,
            retryCount = retryCount,
            leaseExpiresAt = leaseExpiresAt,
            updatedAt = Instant.now().minusSeconds(60),
        ),
    )

    private fun artifactOf(position: Position) =
        requireNotNull(artifactRepository.findByPositionIdAndConfigHash(position.id, coordinator.defaultConfigHash))

    /** The account played [queryFen] itself, under its real hash so the search finds the row. */
    private fun playedQuery(account: ChessAccount): Position {
        val hash = validator.positionHash(queryFen).also { createdHashes += it }
        jdbcTemplate.update("DELETE FROM position WHERE hash = ? AND id NOT IN (SELECT position_id FROM position_occurrence)", hash)
        val position = positionRepository.save(Position(hash = hash, fen = queryFen))
        val game = gameRepository.save(WeaknessTestFixtures.createGame(account = account))
        val occurrence = WeaknessTestFixtures.createOccurrence(game = game, position = position, account = account)
        occurrenceRepository.save(occurrence)
        // Dynamic search returns only times the move was a mistake.
        val analysis = EngineAnalysis(position = position, depth = 10, bestMove = null)
        analysis.moveEvaluations.add(MoveEvaluation(engineAnalysis = analysis, move = occurrence.movePlayed, evalLossFromBest = 2.0))
        engineAnalysisRepository.save(analysis)
        return position
    }

    @Test
    fun `a stored artifact gives the query the corpus tokens without calling the engine`() {
        val account = newAccount()
        val position = playedQuery(account)
        stored(position)

        val result = search(account)

        assertEquals("STORED", result.queryTokensSource)
        assertNull(result.fallbackReason)
        assertEquals(line, result.queryPrincipalVariations.single().moves)
        assertEquals(10, result.queryAchievedDepth)
        assertEquals(listOf(position.id), result.results.map { it.positionId })
        val candidateTokens = corpus().loadPersonalDynamicPositions(account).single().terms
        assertTrue(candidateTokens.isNotEmpty())
        assertEquals(candidateTokens, resolver().resolve(queryFen).tokens)
        engineSearches(0)
        verify(stockfish, never()).analyzeMultiPv(any(), any(), any())
    }

    @Test
    fun `without an artifact the query is resolved at depth 10, saved, and scores as it does afterwards`() {
        val account = newAccount()
        val position = playedQuery(account)
        whenever(stockfish.batchResolveContinuations(any(), any(), any(), anyOrNull())).thenAnswer { invocation ->
            val candidates = invocation.getArgument<List<Pair<UUID, String>>>(1)
            val candidateLine = ContinuationResult(SearchStatus.COMPLETED, 16, listOf(PrincipalVariation(1, line, 16)))
            BatchContinuationResult(
                queryResult = candidateLine,
                candidateResults = candidates.associate { (id, _) -> id to candidateLine },
                fallbackReason = null,
                shortlistedCount = candidates.size,
                engineAttemptedCount = candidates.size,
                engineCompletedCount = candidates.size,
            )
        }

        val first = search(account)
        val second = search(account)

        assertTrue(first.results.single().score > 0.0)
        assertEquals(first.results.map { it.positionId to it.score }, second.results.map { it.positionId to it.score })
        assertEquals("ENGINE", first.queryTokensSource)
        assertEquals("STORED", second.queryTokensSource)
        assertEquals(first.queryPrincipalVariations, second.queryPrincipalVariations)
        assertEquals(PositionContinuationStatus.COMPLETED, artifactOf(position).status)
        verify(stockfish).analyzeFullPv(org.mockito.kotlin.eq(queryFen), org.mockito.kotlin.eq(10), any(), anyOrNull(), any())
        engineSearches(1)
        verify(stockfish, never()).analyzeMultiPv(any(), any(), any())
    }

    @Test
    fun `a typed position with no row gets one with fixed move counters, and the next search reads it`() {
        val account = newAccount()
        val typed = "4k3/8/8/8/8/8/5PP1/R3K3 w - - 57 90"
        val hash = validator.positionHash(typed).also { createdHashes += it }
        jdbcTemplate.update("DELETE FROM position WHERE hash = ?", hash)

        search(account, typed)
        val second = search(account, "4k3/8/8/8/8/8/5PP1/R3K3 w - - 0 1")

        assertEquals("4k3/8/8/8/8/8/5PP1/R3K3 w - - 0 1", requireNotNull(positionRepository.findByHash(hash)).fen)
        assertEquals("STORED", second.queryTokensSource)
        engineSearches(1)
    }

    @Test
    fun `the same position with other move counters finds the stored artifact`() {
        val account = newAccount()
        stored(playedQuery(account))

        val result = search(account, "4k3/8/8/8/8/8/6P1/R3K3 w - - 33 71")

        assertEquals("STORED", result.queryTokensSource)
        engineSearches(0)
    }

    enum class Unusable { OTHER_CONFIG, PENDING, FAILED, FAILED_EXHAUSTED, INCOMPLETE_LIMIT, OPERATIONAL_FAILURE }

    @ParameterizedTest
    @EnumSource(Unusable::class)
    fun `an artifact that cannot be used is resolved live instead`(case: Unusable) {
        val account = newAccount()
        val position = playedQuery(account)
        when (case) {
            Unusable.OTHER_CONFIG -> stored(position, hash = configHash)
            Unusable.PENDING -> stored(position, resolution = null, status = PositionContinuationStatus.PENDING)
            Unusable.FAILED -> stored(position, resolution = null, status = PositionContinuationStatus.FAILED)
            Unusable.FAILED_EXHAUSTED ->
                stored(position, resolution = null, status = PositionContinuationStatus.FAILED, retryCount = 3)
            Unusable.INCOMPLETE_LIMIT -> stored(position, resolution = TacticalResolutionStatus.INCOMPLETE_LIMIT)
            Unusable.OPERATIONAL_FAILURE -> stored(position, resolution = TacticalResolutionStatus.OPERATIONAL_FAILURE)
        }

        val result = search(account)

        assertEquals("ENGINE", result.queryTokensSource)
        assertNull(result.fallbackReason)
        assertEquals(TacticalResolutionStatus.RESOLVED_QUIET, artifactOf(position).resolutionStatus)
        assertEquals(if (case == Unusable.FAILED_EXHAUSTED) 3 else 0, artifactOf(position).retryCount)
        engineSearches(1)
    }

    @Test
    fun `an engine that cannot analyse the query gives an empty result that says so`() {
        val account = newAccount()
        playedQuery(account)
        whenever(stockfish.analyzeFullPv(any(), any(), any(), anyOrNull(), any())).thenReturn(FullPvAnalysisResult(0, emptyList()))

        val result = search(account)

        assertEquals("ENGINE_FAILED", result.fallbackReason)
        assertNull(result.queryTokensSource)
        assertEquals("DYNAMIC", result.mode)
        assertTrue(result.results.isEmpty())
    }

    @Test
    fun `a failed live run leaves a finished but incomplete artifact as it was`() {
        val account = newAccount()
        val position = playedQuery(account)
        stored(position, resolution = TacticalResolutionStatus.INCOMPLETE_LIMIT)
        whenever(stockfish.analyzeFullPv(any(), any(), any(), anyOrNull(), any())).thenReturn(FullPvAnalysisResult(0, emptyList()))

        val result = search(account)

        assertEquals("ENGINE_FAILED", result.fallbackReason)
        val after = artifactOf(position)
        assertEquals(PositionContinuationStatus.COMPLETED, after.status)
        assertEquals(TacticalResolutionStatus.INCOMPLETE_LIMIT, after.resolutionStatus)
        assertNull(after.leaseToken)
    }

    @Test
    fun `a query that needs the engine when no permit is free says capacity is exceeded`() {
        val account = newAccount()
        playedQuery(account)

        val result = holdingAllPermits { search(account) }

        assertEquals("CAPACITY_EXCEEDED", result.fallbackReason)
        assertNull(result.queryTokensSource)
        assertTrue(result.results.isEmpty())
        engineSearches(0)
    }

    @Test
    fun `a stored query with no permit free returns the matches unchecked`() {
        val account = newAccount()
        val position = playedQuery(account)
        stored(position)

        val result = holdingAllPermits { search(account) }

        assertEquals("CAPACITY_EXCEEDED", result.fallbackReason)
        assertEquals("STORED", result.queryTokensSource)
        assertEquals(listOf(position.id), result.results.map { it.positionId })
        assertEquals(0, result.engineCompletedCount)
    }

    private fun <T> holdingAllPermits(block: () -> T): T =
        permits.withPermitOrFallback(
            onPermitAcquired = { permits.withPermitOrFallback(block, { error("no second permit") }) },
            onCapacityExceeded = { error("no first permit") },
        )

    @Test
    fun `a failed candidate batch returns the matches unordered by the engine with the reason`() {
        val account = newAccount()
        val position = playedQuery(account)
        stored(position)
        whenever(stockfish.batchResolveContinuations(any(), any(), any(), anyOrNull())).thenThrow(RuntimeException("engine gone"))

        val result = search(account)

        assertEquals("ENGINE_FAILED", result.fallbackReason)
        assertEquals("STORED", result.queryTokensSource)
        assertEquals(listOf(position.id), result.results.map { it.positionId })
    }

    @Test
    fun `a resolved query with no line says NO_QUERY_PV for either source`() {
        val account = newAccount()
        val position = playedQuery(account)
        engineReturns(emptyList())

        val live = search(account)
        val again = search(account)

        assertEquals("NO_QUERY_PV" to "ENGINE", live.fallbackReason to live.queryTokensSource)
        assertEquals("NO_QUERY_PV" to "STORED", again.fallbackReason to again.queryTokensSource)
        assertEquals("", artifactOf(position).resolvedMoves)
    }

    @Test
    fun `a line that gives no tokens says NO_DYNAMIC_TOKENS for either source`() {
        val account = newAccount()
        val position = playedQuery(account)
        engineReturns(line, TerminationReason.PLY_LIMIT)

        val live = search(account)

        assertEquals("NO_DYNAMIC_TOKENS" to "ENGINE", live.fallbackReason to live.queryTokensSource)

        stored(position.also { jdbcTemplate.update("DELETE FROM position_continuation_artifact WHERE position_id = ?", it.id) })
        val tokenless: DynamicTacticalScorer = mock()
        whenever(tokenless.extractDynamicTokensFromResolved(any(), anyOrNull())).thenReturn(emptyMap())

        val fromStore = search(account, with = service(tokenless))

        assertEquals("NO_DYNAMIC_TOKENS" to "STORED", fromStore.fallbackReason to fromStore.queryTokensSource)
    }

    @Test
    fun `a checkmate query says NO_QUERY_PV without the engine or a saved row`() {
        val account = newAccount()
        val mate = "rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3"

        val result = search(account, mate)

        assertEquals("NO_QUERY_PV" to "ENGINE", result.fallbackReason to result.queryTokensSource)
        assertNull(positionRepository.findByHash(validator.positionHash(mate)))
        engineSearches(0)
    }

    @Test
    fun `two simultaneous first searches resolve the query once and both get results`() {
        val account = newAccount()
        val position = playedQuery(account)
        val engineStarted = CountDownLatch(1)
        val release = CountDownLatch(1)
        whenever(stockfish.analyzeFullPv(any(), any(), any(), anyOrNull(), any())).thenAnswer {
            engineStarted.countDown()
            release.await(10, TimeUnit.SECONDS)
            FullPvAnalysisResult(10, line)
        }
        val shared = service()
        val pool = Executors.newFixedThreadPool(2)
        try {
            val first = pool.submit<SimilarPositionsResult> { search(account, with = shared) }
            assertTrue(engineStarted.await(10, TimeUnit.SECONDS))
            val second = pool.submit<SimilarPositionsResult> { search(account, with = shared) }
            Thread.sleep(500)
            release.countDown()

            val results = listOf(first.get(20, TimeUnit.SECONDS), second.get(20, TimeUnit.SECONDS))

            assertEquals(listOf("ENGINE", "STORED"), results.map { it.queryTokensSource })
            assertEquals(listOf(listOf(position.id), listOf(position.id)), results.map { r -> r.results.map { it.positionId } })
            engineSearches(1)
        } finally {
            release.countDown()
            pool.shutdownNow()
        }
    }

    @Test
    fun `a holder that died leaves a finished but incomplete row to be resolved when its lease runs out`() {
        val account = newAccount()
        val position = playedQuery(account)
        stored(position, resolution = TacticalResolutionStatus.INCOMPLETE_LIMIT, leaseExpiresAt = Instant.now().plusSeconds(1))

        val result = search(account)

        assertEquals("ENGINE", result.queryTokensSource)
        assertNull(result.fallbackReason)
        engineSearches(1)
    }

    @Test
    fun `a structural search lists the searched position itself first only when asked`() {
        val account = newAccount()
        val position = playedQuery(account)
        val gameId =
            occurrenceRepository
                .findAllByChessAccountIdAndPositionIdIn(account.id, listOf(position.id))
                .single()
                .game.id

        fun structural(
            include: Boolean,
            excludeGameId: UUID? = null,
        ) = service().findSimilarPositions(
            queryFen = queryFen,
            account = account,
            mode = SimilarityRetrievalMode.STRUCTURAL,
            excludeGameId = excludeGameId,
            includeQueryPosition = include,
        )

        val asked = structural(include = true).results

        assertEquals(position.id, asked.first().positionId)
        assertEquals(1 to 1, asked.first().rank to asked.first().timesReached)
        assertTrue(structural(include = false).results.none { it.positionId == position.id })
        assertTrue(structural(include = true, excludeGameId = gameId).results.none { it.positionId == position.id })
    }
}
