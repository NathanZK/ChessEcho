package com.chessprobe.controller

import com.chessprobe.domain.ContinuationMode
import com.chessprobe.dto.TrainingAttemptRequest
import com.chessprobe.dto.TrainingAttemptResponse
import com.chessprobe.service.TrainingAttemptService
import com.chessprobe.service.continuation.ContinuationResult
import com.chessprobe.service.continuation.ContinuationService
import com.fasterxml.jackson.module.kotlin.jacksonObjectMapper
import org.junit.jupiter.api.Test
import org.junit.jupiter.params.ParameterizedTest
import org.junit.jupiter.params.provider.ValueSource
import org.mockito.kotlin.mock
import org.mockito.kotlin.verify
import org.mockito.kotlin.verifyNoInteractions
import org.mockito.kotlin.whenever
import org.springframework.http.MediaType
import org.springframework.http.converter.json.MappingJackson2HttpMessageConverter
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post
import org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath
import org.springframework.test.web.servlet.result.MockMvcResultMatchers.status
import org.springframework.test.web.servlet.setup.MockMvcBuilders
import java.time.Instant
import java.util.UUID

private const val FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"

class PuzzleControllerTest {
    private val trainingAttemptService: TrainingAttemptService = mock()
    private val continuationService: ContinuationService = mock()
    private val objectMapper = jacksonObjectMapper().findAndRegisterModules()
    private val mockMvc =
        MockMvcBuilders
            .standaloneSetup(
                PuzzleController(
                    trainingAttemptService = trainingAttemptService,
                    continuationService = continuationService,
                ),
            ).setControllerAdvice(GlobalExceptionHandler())
            .setMessageConverters(MappingJackson2HttpMessageConverter(objectMapper))
            .build()

    @ParameterizedTest
    @ValueSource(strings = ["STOPWATCH", "COUNTDOWN"])
    fun `valid UUID JSON reaches the training service`(mode: String) {
        val request =
            TrainingAttemptRequest(
                attemptId = UUID.randomUUID(),
                puzzleId = "puzzle-1",
                solved = true,
                fen = FEN,
                playerColor = "WHITE",
                mode = mode,
                elapsedMs = 1_250,
                allowedMs = if (mode == "COUNTDOWN") 5_000 else null,
                outcome = "SUBMITTED",
            )
        whenever(trainingAttemptService.submitAttempt(null, request)).thenReturn(
            TrainingAttemptResponse(
                attemptId = request.attemptId,
                puzzleId = request.puzzleId,
                mode = request.mode,
                elapsedMs = request.elapsedMs,
                allowedMs = request.allowedMs,
                outcome = request.outcome,
                recordedAt = Instant.parse("2026-01-01T00:00:00Z"),
                solved = true,
                hintUsed = false,
            ),
        )

        mockMvc
            .perform(
                post("/api/puzzles/attempt")
                    .contentType(MediaType.APPLICATION_JSON)
                    .content(objectMapper.writeValueAsString(request)),
            ).andExpect(status().isOk)

        verify(trainingAttemptService).submitAttempt(null, request)
    }

    @Test
    fun `legacy attempt identifier is rejected before the training service runs`() {
        mockMvc
            .perform(
                post("/api/puzzles/attempt")
                    .contentType(MediaType.APPLICATION_JSON)
                    .content(
                        """
                        {
                          "attemptId": "attempt-puzzle-1-123-random",
                          "puzzleId": "puzzle-1",
                          "mode": "STOPWATCH",
                          "elapsedMs": 1250,
                          "outcome": "SUBMITTED"
                        }
                        """.trimIndent(),
                    ),
            ).andExpect(status().isBadRequest)
            .andExpect(jsonPath("$.error").value("VALIDATION_ERROR"))

        verifyNoInteractions(trainingAttemptService)
    }

    @Test
    fun `getContinuation returns 404 Not Found when candidates list is empty`() {
        val fen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"
        whenever(continuationService.getContinuation(fen = fen, mode = ContinuationMode.ENGINE))
            .thenReturn(
                ContinuationResult(
                    fen = fen,
                    requestedMode = ContinuationMode.ENGINE,
                    effectiveProvider = "ENGINE",
                    candidates = emptyList(),
                ),
            )

        mockMvc
            .perform(
                get("/api/puzzles/continuation")
                    .param("fen", fen)
                    .param("mode", "ENGINE"),
            ).andExpect(status().isNotFound)
    }
}
