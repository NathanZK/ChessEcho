package com.chessprobe.controller

import com.chessprobe.dto.GameAnalysisResponseDto
import com.chessprobe.dto.GameAnalysisStatus
import com.chessprobe.service.GameAnalysisService
import com.chessprobe.service.GameAnalysisStart
import org.junit.jupiter.api.Test
import org.mockito.kotlin.anyOrNull
import org.mockito.kotlin.eq
import org.mockito.kotlin.whenever
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.test.autoconfigure.web.servlet.WebMvcTest
import org.springframework.boot.test.mock.mockito.MockBean
import org.springframework.http.HttpHeaders
import org.springframework.http.HttpStatus
import org.springframework.test.web.servlet.MockMvc
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post
import org.springframework.test.web.servlet.result.MockMvcResultMatchers.header
import org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath
import org.springframework.test.web.servlet.result.MockMvcResultMatchers.status
import org.springframework.web.server.ResponseStatusException
import java.util.UUID

@WebMvcTest(GameAnalysisController::class)
class GameAnalysisControllerTest {
    @Autowired
    private lateinit var mockMvc: MockMvc

    @MockBean
    private lateinit var gameAnalysisService: GameAnalysisService

    private val gameId = UUID.randomUUID()

    @Test
    fun `an accepted start is 202 with the status and no access token for a signed-in caller`() {
        whenever(gameAnalysisService.start(eq(gameId), anyOrNull(), anyOrNull(), anyOrNull()))
            .thenReturn(GameAnalysisStart(false, response(GameAnalysisStatus.IN_PROGRESS)))

        mockMvc
            .perform(post("/api/games/{id}/analyze", gameId))
            .andExpect(status().isAccepted)
            .andExpect(jsonPath("$.analysisStatus").value("IN_PROGRESS"))
            .andExpect(jsonPath("$.movesTotal").value(6))
            .andExpect(jsonPath("$.accessToken").doesNotExist())
    }

    @Test
    fun `a busy engine is 429 with Retry-After`() {
        whenever(gameAnalysisService.start(eq(gameId), anyOrNull(), anyOrNull(), anyOrNull()))
            .thenReturn(GameAnalysisStart(true, response(GameAnalysisStatus.NOT_ANALYZED)))

        mockMvc
            .perform(post("/api/games/{id}/analyze", gameId))
            .andExpect(status().isTooManyRequests)
            .andExpect(header().string(HttpHeaders.RETRY_AFTER, "5"))
            .andExpect(jsonPath("$.analysisStatus").value("NOT_ANALYZED"))
    }

    @Test
    fun `reading an unknown game is 404`() {
        whenever(gameAnalysisService.read(eq(gameId), anyOrNull(), anyOrNull()))
            .thenThrow(ResponseStatusException(HttpStatus.NOT_FOUND, "Game not found: $gameId"))

        mockMvc.perform(get("/api/games/{id}/analysis", gameId)).andExpect(status().isNotFound)
    }

    private fun response(analysisStatus: GameAnalysisStatus) =
        GameAnalysisResponseDto(
            gameId = gameId,
            whiteUsername = "white",
            blackUsername = "black",
            timeControl = "blitz",
            playedAt = null,
            result = "WIN",
            analysisStatus = analysisStatus,
            movesAnalysed = 0,
            movesTotal = 6,
            plies = emptyList(),
        )
}
