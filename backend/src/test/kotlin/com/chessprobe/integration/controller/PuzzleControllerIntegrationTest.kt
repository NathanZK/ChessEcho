package com.chessprobe.integration.controller

import com.chessprobe.domain.ContinuationMode
import com.chessprobe.domain.continuation.TerminationReason
import com.chessprobe.dto.ContinuationResponse
import com.chessprobe.service.EngineCandidate
import com.chessprobe.service.EvalScore
import com.chessprobe.service.PvContinuationResult
import com.chessprobe.service.StockfishService
import org.junit.jupiter.api.Test
import org.mockito.kotlin.any
import org.mockito.kotlin.eq
import org.mockito.kotlin.whenever
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.test.context.SpringBootTest
import org.springframework.boot.test.mock.mockito.MockBean
import org.springframework.boot.test.web.client.TestRestTemplate
import org.springframework.http.HttpMethod
import org.springframework.http.HttpStatus
import org.springframework.test.context.ActiveProfiles
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
@ActiveProfiles("test")
class PuzzleControllerIntegrationTest {
    @Autowired
    private lateinit var restTemplate: TestRestTemplate

    @MockBean
    private lateinit var stockfishService: StockfishService

    @Test
    fun `getContinuation endpoint with mode ENGINE returns requestedMode ENGINE and effectiveProvider ENGINE`() {
        val fen = "r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3"
        val engineCandidates =
            listOf(
                EngineCandidate("Bb5", EvalScore(cp = 40, mate = null)),
                EngineCandidate("Bc4", EvalScore(cp = 35, mate = null)),
            )
        whenever(stockfishService.analyzeMultiPv(fen, 16, 5)).thenReturn(engineCandidates)

        val response =
            restTemplate.exchange(
                "/api/puzzles/continuation?fen={fen}&mode=ENGINE",
                HttpMethod.GET,
                null,
                ContinuationResponse::class.java,
                fen,
            )

        assertEquals(HttpStatus.OK, response.statusCode)
        val body = response.body
        assertNotNull(body)
        assertEquals(ContinuationMode.ENGINE, body.requestedMode)
        assertEquals("ENGINE", body.effectiveProvider)
        assertEquals(2, body.candidates.size)
        assertEquals("Bb5", body.candidates[0].move)
        assertEquals("ENGINE", body.candidates[0].providerType)
        assertEquals(40, body.candidates[0].evalCp)
        assertEquals(0.0, body.candidates[0].evalLoss)
        assertEquals("r1bqkbnr/pppp1ppp/2n5/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3", body.candidates[0].resultingFen)

        assertEquals("Bc4", body.candidates[1].move)
        assertEquals("ENGINE", body.candidates[1].providerType)
        assertEquals(35, body.candidates[1].evalCp)
        assertEquals(0.05, body.candidates[1].evalLoss!!, 0.001)
    }

    @Test
    fun `getContinuation endpoint serializes candidate continuation fields to JSON camelCase`() {
        val fen = "r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3"
        val engineCandidates = listOf(EngineCandidate("Bb5", EvalScore(cp = 40, mate = null)))
        whenever(stockfishService.analyzeMultiPv(fen, 16, 5)).thenReturn(engineCandidates)

        val bb5Fen = "r1bqkbnr/pppp1ppp/2n5/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3"
        val continuationResult =
            PvContinuationResult(
                originalFen = bb5Fen,
                terminalFen = "r1bqkbnr/1ppp1ppp/p1n5/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 0 4",
                moves = listOf("a7a6"),
                sanMoves = listOf("a6"),
                score = EvalScore(cp = 40, mate = null),
                pliesResolved = 1,
                isTerminal = false,
                terminationReason = TerminationReason.QUIET_STOP,
            )
        whenever(stockfishService.resolveForcingPvContinuation(eq(bb5Fen), any())).thenReturn(continuationResult)

        val response =
            restTemplate.exchange(
                "/api/puzzles/continuation?fen={fen}&mode=ENGINE",
                HttpMethod.GET,
                null,
                String::class.java,
                fen,
            )

        assertEquals(HttpStatus.OK, response.statusCode)
        val json = response.body
        assertNotNull(json)
        assertTrue(json.contains("\"continuationMoves\":[\"a7a6\"]"))
        assertTrue(json.contains("\"continuationSanMoves\":[\"a6\"]"))
        assertTrue(json.contains("\"terminalFen\":"))
        assertTrue(json.contains("\"pliesResolved\":1"))
        assertTrue(json.contains("\"isTerminal\":false"))
        assertTrue(json.contains("\"terminationReason\":\"QUIET_STOP\""))
    }

    @Test
    fun `evaluateMove endpoint evaluates legal move and returns MoveEvaluationResponse`() {
        val fen = "r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3"
        val engineCandidates =
            listOf(
                EngineCandidate("Bb5", EvalScore(cp = 80, mate = null)),
                EngineCandidate("Bc4", EvalScore(cp = 65, mate = null)),
            )
        whenever(stockfishService.analyzeMultiPv(fen, 16, 5)).thenReturn(engineCandidates)

        val response =
            restTemplate.exchange(
                "/api/puzzles/evaluate-move?fen={fen}&move={move}",
                HttpMethod.GET,
                null,
                com.chessprobe.dto.MoveEvaluationResponse::class.java,
                fen,
                "Bc4",
            )

        assertEquals(HttpStatus.OK, response.statusCode)
        val body = response.body
        assertNotNull(body)
        assertEquals(fen, body.fen)
        assertEquals("Bc4", body.move)
        assertEquals("Bb5", body.bestMove)
        assertEquals(80, body.bestEvalCp)
        assertEquals(65, body.evalCp)
        assertEquals(0.15, body.evalLoss)
        assertEquals(0.80, body.maxEvalLoss)
        assertEquals(0.80, body.threshold)
        assertTrue(body.acceptable)
    }

    @Test
    fun `evaluateMove endpoint returns 400 Bad Request for illegal move`() {
        val fen = "r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3"

        val response =
            restTemplate.exchange(
                "/api/puzzles/evaluate-move?fen={fen}&move={move}",
                HttpMethod.GET,
                null,
                String::class.java,
                fen,
                "e8",
            )

        assertEquals(HttpStatus.BAD_REQUEST, response.statusCode)
    }
}
