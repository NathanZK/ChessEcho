package com.chessprobe.controller

import com.chessprobe.dto.GameAnalysisResponseDto
import com.chessprobe.dto.GameAnalysisStartRequest
import com.chessprobe.service.GameAnalysisService
import com.chessprobe.service.auth.AuthenticatedPrincipal
import com.chessprobe.web.OptionalAuthenticatedPrincipal
import com.chessprobe.web.SessionAuthenticationFilter
import org.springframework.http.HttpHeaders
import org.springframework.http.HttpStatus
import org.springframework.http.ResponseEntity
import org.springframework.web.bind.annotation.GetMapping
import org.springframework.web.bind.annotation.PathVariable
import org.springframework.web.bind.annotation.PostMapping
import org.springframework.web.bind.annotation.RequestAttribute
import org.springframework.web.bind.annotation.RequestBody
import org.springframework.web.bind.annotation.RequestHeader
import org.springframework.web.bind.annotation.RequestMapping
import org.springframework.web.bind.annotation.RestController
import java.util.UUID

/**
 * Per-game engine analysis (#889). Signed-in callers may analyse and read any existing game; a guest names the
 * username the game was imported for, and reads with the access token the start returned.
 */
@RestController
@RequestMapping("/api/games")
class GameAnalysisController(
    private val gameAnalysisService: GameAnalysisService,
) {
    /**
     * Starts or joins background analysis of game [id] and returns 202 with what is stored so far. Requires the CSRF
     * header.
     *
     * 429 with `Retry-After: 5` and the stored analysis when no engine capacity is free; 404 for an unknown game or
     * another account's; for a guest, 400 without a username and 409 `ANALYSIS_ALREADY_RUNNING` without the token
     * while a job runs.
     */
    @PostMapping("/{id}/analyze")
    fun analyzeGame(
        @PathVariable id: UUID,
        @RequestBody(required = false) request: GameAnalysisStartRequest?,
        @RequestHeader(name = "X-Analysis-Token", required = false) accessToken: String?,
        @OptionalAuthenticatedPrincipal
        @RequestAttribute(name = SessionAuthenticationFilter.PRINCIPAL_ATTRIBUTE, required = false)
        principal: AuthenticatedPrincipal?,
    ): ResponseEntity<GameAnalysisResponseDto> {
        val start = gameAnalysisService.start(id, principal, request, accessToken)
        return if (start.busy) {
            ResponseEntity
                .status(HttpStatus.TOO_MANY_REQUESTS)
                .header(HttpHeaders.RETRY_AFTER, "5")
                .body(start.response)
        } else {
            ResponseEntity.status(HttpStatus.ACCEPTED).body(start.response)
        }
    }

    /**
     * The stored analysis and progress of game [id], without running the engine. 404 for an unknown game, and for a
     * guest without the access token of the game's account.
     */
    @GetMapping("/{id}/analysis")
    fun getAnalysis(
        @PathVariable id: UUID,
        @RequestHeader(name = "X-Analysis-Token", required = false) accessToken: String?,
        @OptionalAuthenticatedPrincipal
        @RequestAttribute(name = SessionAuthenticationFilter.PRINCIPAL_ATTRIBUTE, required = false)
        principal: AuthenticatedPrincipal?,
    ): GameAnalysisResponseDto = gameAnalysisService.read(id, principal, accessToken)
}
