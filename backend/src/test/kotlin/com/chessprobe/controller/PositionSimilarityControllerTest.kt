package com.chessprobe.controller

import com.chessprobe.domain.ChessAccount
import com.chessprobe.domain.Platform
import com.chessprobe.domain.SimilarityRetrievalMode
import com.chessprobe.domain.continuation.PrincipalVariation
import com.chessprobe.domain.continuation.SearchStatus
import com.chessprobe.service.AccountOwnershipService
import com.chessprobe.service.similarity.FenPositionValidator
import com.chessprobe.service.similarity.PositionSimilarityService
import com.chessprobe.service.similarity.PreparationProgress
import com.chessprobe.service.similarity.PreparationState
import com.chessprobe.service.similarity.SimilarPositionMatch
import com.chessprobe.service.similarity.SimilarPositionsResult
import com.fasterxml.jackson.module.kotlin.jacksonObjectMapper
import org.junit.jupiter.api.Test
import org.mockito.kotlin.anyOrNull
import org.mockito.kotlin.eq
import org.mockito.kotlin.mock
import org.mockito.kotlin.verify
import org.mockito.kotlin.whenever
import org.springframework.http.converter.json.MappingJackson2HttpMessageConverter
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get
import org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath
import org.springframework.test.web.servlet.result.MockMvcResultMatchers.status
import org.springframework.test.web.servlet.setup.MockMvcBuilders
import java.util.UUID

class PositionSimilarityControllerTest {
    private val positionSimilarityService: PositionSimilarityService = mock()
    private val accountOwnershipService: AccountOwnershipService = mock()
    private val fenPositionValidator = FenPositionValidator()
    private val objectMapper = jacksonObjectMapper().findAndRegisterModules()

    private val mockMvc =
        MockMvcBuilders
            .standaloneSetup(
                PositionSimilarityController(
                    positionSimilarityService = positionSimilarityService,
                    accountOwnershipService = accountOwnershipService,
                    fenPositionValidator = fenPositionValidator,
                ),
            ).setControllerAdvice(GlobalExceptionHandler())
            .setMessageConverters(MappingJackson2HttpMessageConverter(objectMapper))
            .build()

    private val queryFen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"
    private val testAccount =
        ChessAccount(
            id = UUID.randomUUID(),
            platform = "CHESS_COM",
            username = "testuser",
        )

    @Test
    fun `rejects depth outside 4 to 12 range`() {
        whenever(accountOwnershipService.resolvePrivateRead(eq(Platform.CHESS_COM), eq("testuser"), anyOrNull()))
            .thenReturn(testAccount)

        mockMvc
            .perform(
                get("/api/positions/similar")
                    .param("fen", queryFen)
                    .param("username", "testuser")
                    .param("depth", "3"),
            ).andExpect(status().isBadRequest)

        mockMvc
            .perform(
                get("/api/positions/similar")
                    .param("fen", queryFen)
                    .param("username", "testuser")
                    .param("depth", "13"),
            ).andExpect(status().isBadRequest)
    }

    @Test
    fun `rejects multiPv outside 1 to 5 range`() {
        whenever(accountOwnershipService.resolvePrivateRead(eq(Platform.CHESS_COM), eq("testuser"), anyOrNull()))
            .thenReturn(testAccount)

        mockMvc
            .perform(
                get("/api/positions/similar")
                    .param("fen", queryFen)
                    .param("username", "testuser")
                    .param("multiPv", "0"),
            ).andExpect(status().isBadRequest)

        mockMvc
            .perform(
                get("/api/positions/similar")
                    .param("fen", queryFen)
                    .param("username", "testuser")
                    .param("multiPv", "6"),
            ).andExpect(status().isBadRequest)
    }

    @Test
    fun `passes depth and multiPv to service and maps response DTO fields`() {
        whenever(accountOwnershipService.resolvePrivateRead(eq(Platform.CHESS_COM), eq("testuser"), anyOrNull()))
            .thenReturn(testAccount)

        val posId = UUID.randomUUID()
        val mockResult = buildMockResult(posId)

        whenever(
            positionSimilarityService.findSimilarPositions(
                queryFen = eq(queryFen),
                account = eq(testAccount),
                minScore = eq(0.0),
                limit = eq(20),
                depth = eq(8),
                multiPv = eq(2),
                mode = eq(SimilarityRetrievalMode.STRUCTURAL),
                alpha = eq(0.60),
                maxPositionsPerGame = eq(1),
                excludeGameId = anyOrNull(),
                includeQueryPosition = eq(false),
            ),
        ).thenReturn(mockResult)

        mockMvc
            .perform(
                get("/api/positions/similar")
                    .param("fen", queryFen)
                    .param("username", "testuser")
                    .param("depth", "8")
                    .param("multiPv", "2"),
            ).andExpect(status().isOk)
            .andExpect(jsonPath("$.dynamicSimilarityApplied").value(true))
            .andExpect(jsonPath("$.queryStatus").value("COMPLETED"))
            .andExpect(jsonPath("$.queryAchievedDepth").value(8))
            .andExpect(jsonPath("$.queryPrincipalVariations[0].rank").value(1))
            .andExpect(jsonPath("$.queryPrincipalVariations[0].moves[0]").value("e2e4"))
            .andExpect(jsonPath("$.results[0].rank").value(1))
            .andExpect(jsonPath("$.results[0].score").value(14.82))
            .andExpect(jsonPath("$.results[0].staticScore").value(12.45))
            .andExpect(jsonPath("$.results[0].dynamicScore").value(14.82))
            .andExpect(jsonPath("$.results[0].searchStatus").value("COMPLETED"))
            .andExpect(jsonPath("$.results[0].achievedDepth").value(8))
            .andExpect(jsonPath("$.results[0].principalVariations[0].rank").value(1))
            .andExpect(jsonPath("$.results[0].principalVariations[0].moves[0]").value("d2d4"))

        verify(positionSimilarityService).findSimilarPositions(
            queryFen = eq(queryFen),
            account = eq(testAccount),
            minScore = eq(0.0),
            limit = eq(20),
            depth = eq(8),
            multiPv = eq(2),
            mode = eq(SimilarityRetrievalMode.STRUCTURAL),
            alpha = eq(0.60),
            maxPositionsPerGame = eq(1),
            excludeGameId = anyOrNull(),
            includeQueryPosition = eq(false),
        )
    }

    @Test
    fun `maps the preparation progress of a dynamic result and leaves it null otherwise`() {
        whenever(accountOwnershipService.resolvePrivateRead(eq(Platform.CHESS_COM), eq("testuser"), anyOrNull()))
            .thenReturn(testAccount)
        val withPreparation =
            buildMockResult(UUID.randomUUID()).copy(preparation = PreparationProgress(PreparationState.RUNNING, 120, 300))
        whenever(
            positionSimilarityService.findSimilarPositions(
                queryFen = eq(queryFen),
                account = eq(testAccount),
                minScore = eq(0.0),
                limit = eq(20),
                depth = eq(8),
                multiPv = eq(1),
                mode = eq(SimilarityRetrievalMode.DYNAMIC),
                alpha = eq(0.60),
                maxPositionsPerGame = eq(1),
                excludeGameId = anyOrNull(),
                includeQueryPosition = eq(false),
            ),
        ).thenReturn(withPreparation)
        whenever(
            positionSimilarityService.findSimilarPositions(
                queryFen = eq(queryFen),
                account = eq(testAccount),
                minScore = eq(0.0),
                limit = eq(20),
                depth = eq(8),
                multiPv = eq(1),
                mode = eq(SimilarityRetrievalMode.STRUCTURAL),
                alpha = eq(0.60),
                maxPositionsPerGame = eq(1),
                excludeGameId = anyOrNull(),
                includeQueryPosition = eq(false),
            ),
        ).thenReturn(buildMockResult(UUID.randomUUID()))

        mockMvc
            .perform(get("/api/positions/similar").param("fen", queryFen).param("username", "testuser").param("mode", "DYNAMIC"))
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.preparationState").value("RUNNING"))
            .andExpect(jsonPath("$.preparedPositions").value(120))
            .andExpect(jsonPath("$.totalPositions").value(300))
        mockMvc
            .perform(get("/api/positions/similar").param("fen", queryFen).param("username", "testuser"))
            .andExpect(status().isOk)
            .andExpect(jsonPath("$.preparationState").doesNotExist())
            .andExpect(jsonPath("$.totalPositions").doesNotExist())
    }

    @Test
    fun `rejects invalid retrieval mode with 400 bad request`() {
        whenever(accountOwnershipService.resolvePrivateRead(eq(Platform.CHESS_COM), eq("testuser"), anyOrNull()))
            .thenReturn(testAccount)

        mockMvc
            .perform(
                get("/api/positions/similar")
                    .param("fen", queryFen)
                    .param("username", "testuser")
                    .param("mode", "UNKNOWN_MODE"),
            ).andExpect(status().isBadRequest)
    }

    @Test
    fun `accepts lowercase dynamic mode and forwards parsed enum`() {
        val posId = UUID.randomUUID()
        val mockResult = buildMockResult(posId).copy(mode = "DYNAMIC")
        whenever(accountOwnershipService.resolvePrivateRead(eq(Platform.CHESS_COM), eq("testuser"), anyOrNull()))
            .thenReturn(testAccount)
        whenever(
            positionSimilarityService.findSimilarPositions(
                queryFen = eq(queryFen),
                account = eq(testAccount),
                minScore = eq(0.0),
                limit = eq(20),
                depth = eq(8),
                multiPv = eq(1),
                mode = eq(SimilarityRetrievalMode.DYNAMIC),
                alpha = eq(0.60),
                maxPositionsPerGame = eq(1),
                excludeGameId = anyOrNull(),
                includeQueryPosition = eq(false),
            ),
        ).thenReturn(mockResult)

        mockMvc
            .perform(
                get("/api/positions/similar")
                    .param("fen", queryFen)
                    .param("username", "testuser")
                    .param("mode", "dynamic"),
            ).andExpect(status().isOk)
            .andExpect(jsonPath("$.mode").value("DYNAMIC"))

        verify(positionSimilarityService).findSimilarPositions(
            queryFen = eq(queryFen),
            account = eq(testAccount),
            minScore = eq(0.0),
            limit = eq(20),
            depth = eq(8),
            multiPv = eq(1),
            mode = eq(SimilarityRetrievalMode.DYNAMIC),
            alpha = eq(0.60),
            maxPositionsPerGame = eq(1),
            excludeGameId = anyOrNull(),
            includeQueryPosition = eq(false),
        )
    }

    @Test
    fun `passes excludeGameId to service`() {
        whenever(accountOwnershipService.resolvePrivateRead(eq(Platform.CHESS_COM), eq("testuser"), anyOrNull()))
            .thenReturn(testAccount)
        val posId = UUID.randomUUID()
        val mockResult = buildMockResult(posId)
        val excludeId = UUID.randomUUID()

        whenever(
            positionSimilarityService.findSimilarPositions(
                queryFen = eq(queryFen),
                account = eq(testAccount),
                minScore = eq(0.0),
                limit = eq(20),
                depth = eq(8),
                multiPv = eq(1),
                mode = eq(SimilarityRetrievalMode.STRUCTURAL),
                alpha = eq(0.60),
                maxPositionsPerGame = eq(1),
                excludeGameId = eq(excludeId),
                includeQueryPosition = eq(false),
            ),
        ).thenReturn(mockResult)

        mockMvc
            .perform(
                get("/api/positions/similar")
                    .param("fen", queryFen)
                    .param("username", "testuser")
                    .param("excludeGameId", excludeId.toString()),
            ).andExpect(status().isOk)

        verify(positionSimilarityService).findSimilarPositions(
            queryFen = eq(queryFen),
            account = eq(testAccount),
            minScore = eq(0.0),
            limit = eq(20),
            depth = eq(8),
            multiPv = eq(1),
            mode = eq(SimilarityRetrievalMode.STRUCTURAL),
            alpha = eq(0.60),
            maxPositionsPerGame = eq(1),
            excludeGameId = eq(excludeId),
            includeQueryPosition = eq(false),
        )
    }

    @Test
    fun `rejects maxPositionsPerGame less than 1 with 400 bad request`() {
        whenever(accountOwnershipService.resolvePrivateRead(eq(Platform.CHESS_COM), eq("testuser"), anyOrNull()))
            .thenReturn(testAccount)

        mockMvc
            .perform(
                get("/api/positions/similar")
                    .param("fen", queryFen)
                    .param("username", "testuser")
                    .param("maxPositionsPerGame", "0"),
            ).andExpect(status().isBadRequest)

        mockMvc
            .perform(
                get("/api/positions/similar")
                    .param("fen", queryFen)
                    .param("username", "testuser")
                    .param("maxPositionsPerGame", "-2"),
            ).andExpect(status().isBadRequest)
    }

    @Test
    fun `defaults maxPositionsPerGame to 1 and passes parameter to service`() {
        val posId = UUID.randomUUID()
        val mockResult = buildMockResult(posId)
        whenever(accountOwnershipService.resolvePrivateRead(eq(Platform.CHESS_COM), eq("testuser"), anyOrNull()))
            .thenReturn(testAccount)
        whenever(
            positionSimilarityService.findSimilarPositions(
                queryFen = eq(queryFen),
                account = eq(testAccount),
                minScore = eq(0.0),
                limit = eq(20),
                depth = eq(8),
                multiPv = eq(1),
                mode = eq(SimilarityRetrievalMode.STRUCTURAL),
                alpha = eq(0.60),
                maxPositionsPerGame = eq(1),
                excludeGameId = anyOrNull(),
                includeQueryPosition = eq(false),
            ),
        ).thenReturn(mockResult)

        mockMvc
            .perform(
                get("/api/positions/similar")
                    .param("fen", queryFen)
                    .param("username", "testuser"),
            ).andExpect(status().isOk)

        verify(positionSimilarityService).findSimilarPositions(
            queryFen = eq(queryFen),
            account = eq(testAccount),
            minScore = eq(0.0),
            limit = eq(20),
            depth = eq(8),
            multiPv = eq(1),
            mode = eq(SimilarityRetrievalMode.STRUCTURAL),
            alpha = eq(0.60),
            maxPositionsPerGame = eq(1),
            excludeGameId = anyOrNull(),
            includeQueryPosition = eq(false),
        )
    }

    @Test
    fun `passes custom maxPositionsPerGame to service`() {
        val posId = UUID.randomUUID()
        val mockResult = buildMockResult(posId)
        whenever(accountOwnershipService.resolvePrivateRead(eq(Platform.CHESS_COM), eq("testuser"), anyOrNull()))
            .thenReturn(testAccount)
        whenever(
            positionSimilarityService.findSimilarPositions(
                queryFen = eq(queryFen),
                account = eq(testAccount),
                minScore = eq(0.0),
                limit = eq(20),
                depth = eq(8),
                multiPv = eq(1),
                mode = eq(SimilarityRetrievalMode.STRUCTURAL),
                alpha = eq(0.60),
                maxPositionsPerGame = eq(4),
                excludeGameId = anyOrNull(),
                includeQueryPosition = eq(false),
            ),
        ).thenReturn(mockResult)

        mockMvc
            .perform(
                get("/api/positions/similar")
                    .param("fen", queryFen)
                    .param("username", "testuser")
                    .param("maxPositionsPerGame", "4"),
            ).andExpect(status().isOk)

        verify(positionSimilarityService).findSimilarPositions(
            queryFen = eq(queryFen),
            account = eq(testAccount),
            minScore = eq(0.0),
            limit = eq(20),
            depth = eq(8),
            multiPv = eq(1),
            mode = eq(SimilarityRetrievalMode.STRUCTURAL),
            alpha = eq(0.60),
            maxPositionsPerGame = eq(4),
            excludeGameId = anyOrNull(),
            includeQueryPosition = eq(false),
        )
    }

    @Test
    fun `rejects alpha outside 0 to 1 range or NaN with 400 bad request`() {
        whenever(accountOwnershipService.resolvePrivateRead(eq(Platform.CHESS_COM), eq("testuser"), anyOrNull()))
            .thenReturn(testAccount)

        mockMvc
            .perform(
                get("/api/positions/similar")
                    .param("fen", queryFen)
                    .param("username", "testuser")
                    .param("alpha", "-0.05"),
            ).andExpect(status().isBadRequest)

        mockMvc
            .perform(
                get("/api/positions/similar")
                    .param("fen", queryFen)
                    .param("username", "testuser")
                    .param("alpha", "1.05"),
            ).andExpect(status().isBadRequest)

        mockMvc
            .perform(
                get("/api/positions/similar")
                    .param("fen", queryFen)
                    .param("username", "testuser")
                    .param("alpha", "NaN"),
            ).andExpect(status().isBadRequest)
    }

    @Test
    fun `defaults alpha to 0_60 and passes parameter to service`() {
        val posId = UUID.randomUUID()
        val mockResult = buildMockResult(posId)
        whenever(accountOwnershipService.resolvePrivateRead(eq(Platform.CHESS_COM), eq("testuser"), anyOrNull()))
            .thenReturn(testAccount)
        whenever(
            positionSimilarityService.findSimilarPositions(
                queryFen = eq(queryFen),
                account = eq(testAccount),
                minScore = eq(0.0),
                limit = eq(20),
                depth = eq(8),
                multiPv = eq(1),
                mode = eq(SimilarityRetrievalMode.STRUCTURAL),
                alpha = eq(0.60),
                maxPositionsPerGame = eq(1),
                excludeGameId = anyOrNull(),
                includeQueryPosition = eq(false),
            ),
        ).thenReturn(mockResult)

        mockMvc
            .perform(
                get("/api/positions/similar")
                    .param("fen", queryFen)
                    .param("username", "testuser"),
            ).andExpect(status().isOk)

        verify(positionSimilarityService).findSimilarPositions(
            queryFen = eq(queryFen),
            account = eq(testAccount),
            minScore = eq(0.0),
            limit = eq(20),
            depth = eq(8),
            multiPv = eq(1),
            mode = eq(SimilarityRetrievalMode.STRUCTURAL),
            alpha = eq(0.60),
            maxPositionsPerGame = eq(1),
            excludeGameId = anyOrNull(),
            includeQueryPosition = eq(false),
        )
    }

    @Test
    fun `passes custom alpha to service`() {
        val posId = UUID.randomUUID()
        val mockResult = buildMockResult(posId)
        whenever(accountOwnershipService.resolvePrivateRead(eq(Platform.CHESS_COM), eq("testuser"), anyOrNull()))
            .thenReturn(testAccount)
        whenever(
            positionSimilarityService.findSimilarPositions(
                queryFen = eq(queryFen),
                account = eq(testAccount),
                minScore = eq(0.0),
                limit = eq(20),
                depth = eq(8),
                multiPv = eq(1),
                mode = eq(SimilarityRetrievalMode.STRUCTURAL),
                alpha = eq(0.85),
                maxPositionsPerGame = eq(1),
                excludeGameId = anyOrNull(),
                includeQueryPosition = eq(false),
            ),
        ).thenReturn(mockResult)

        mockMvc
            .perform(
                get("/api/positions/similar")
                    .param("fen", queryFen)
                    .param("username", "testuser")
                    .param("alpha", "0.85"),
            ).andExpect(status().isOk)

        verify(positionSimilarityService).findSimilarPositions(
            queryFen = eq(queryFen),
            account = eq(testAccount),
            minScore = eq(0.0),
            limit = eq(20),
            depth = eq(8),
            multiPv = eq(1),
            mode = eq(SimilarityRetrievalMode.STRUCTURAL),
            alpha = eq(0.85),
            maxPositionsPerGame = eq(1),
            excludeGameId = anyOrNull(),
            includeQueryPosition = eq(false),
        )
    }

    private fun buildMockResult(posId: UUID): SimilarPositionsResult =
        SimilarPositionsResult(
            queryFen = queryFen,
            candidatesEvaluated = 100,
            shortlistedCandidatesCount = 100,
            engineCompletedCount = 98,
            dynamicSimilarityApplied = true,
            fallbackReason = null,
            queryStatus = SearchStatus.COMPLETED,
            queryAchievedDepth = 8,
            queryPrincipalVariations = listOf(PrincipalVariation(1, listOf("e2e4"), 8)),
            results =
                listOf(
                    SimilarPositionMatch(
                        rank = 1,
                        score = 14.82,
                        staticScore = 12.45,
                        dynamicScore = 14.82,
                        positionId = posId,
                        fen = queryFen,
                        canonicalFen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq -",
                        searchStatus = SearchStatus.COMPLETED,
                        achievedDepth = 8,
                        principalVariations = listOf(PrincipalVariation(1, listOf("d2d4"), 8)),
                        occurrences = emptyList(),
                    ),
                ),
        )
}
