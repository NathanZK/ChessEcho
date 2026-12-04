package com.chessprobe.controller

import com.chessprobe.service.MoveEvaluationService
import com.chessprobe.service.StockfishService
import com.chessprobe.service.continuation.ContinuationService
import com.chessprobe.service.continuation.EngineMoveProvider
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.params.ParameterizedTest
import org.junit.jupiter.params.provider.ValueSource
import org.mockito.kotlin.mock
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get
import org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath
import org.springframework.test.web.servlet.result.MockMvcResultMatchers.status
import org.springframework.test.web.servlet.setup.MockMvcBuilders

/**
 * #862: a FEN carrying an extra UCI line is rejected with 400 by the puzzle engine
 * endpoints, and the real StockfishService never starts (so never receives) the engine.
 */
class PuzzleEngineFenInjectionTest {
    private var processStarts = 0
    private val stockfishService =
        StockfishService(processStarter = {
            processStarts++
            throw AssertionError("engine process must not start for an injected FEN")
        })
    private val mockMvc =
        MockMvcBuilders
            .standaloneSetup(
                PuzzleController(
                    continuationService = ContinuationService(EngineMoveProvider(stockfishService)),
                    moveEvaluationService = MoveEvaluationService(stockfishService, mock(), mock()),
                ),
            ).setControllerAdvice(GlobalExceptionHandler())
            .build()

    @ParameterizedTest
    @ValueSource(strings = ["\n", "\r", "\r\n"])
    fun `continuation rejects an injected setoption line before the engine starts`(separator: String) {
        mockMvc
            .perform(get("/api/puzzles/continuation").param("fen", injectedFen(separator)))
            .andExpect(status().isBadRequest)
            .andExpect(jsonPath("$.error").value("VALIDATION_ERROR"))

        assertEquals(0, processStarts)
    }

    @ParameterizedTest
    @ValueSource(strings = ["\n", "\r", "\r\n"])
    fun `evaluate-move rejects an injected setoption line before the engine starts`(separator: String) {
        mockMvc
            .perform(get("/api/puzzles/evaluate-move").param("fen", injectedFen(separator)).param("move", "e4"))
            .andExpect(status().isBadRequest)
            .andExpect(jsonPath("$.error").value("VALIDATION_ERROR"))

        assertEquals(0, processStarts)
    }

    @ParameterizedTest
    @ValueSource(strings = ["8/8/8/8/8/8/8/8 w - - 0 1", "4k3/8/8/8/8/8/8/4K3 w KQkq - 0 1", "4k3/8/8/8/8/8/8/4R1K1 w - - 0 1"])
    fun `continuation rejects an engine-unsafe position before the engine starts`(fen: String) {
        mockMvc
            .perform(get("/api/puzzles/continuation").param("fen", fen))
            .andExpect(status().isBadRequest)
            .andExpect(jsonPath("$.error").value("VALIDATION_ERROR"))

        assertEquals(0, processStarts)
    }

    private fun injectedFen(separator: String) =
        "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1 ${separator}setoption name Debug Log File value /tmp/sf.log"
}
