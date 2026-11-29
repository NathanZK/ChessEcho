package com.chessprobe.controller

import com.chessprobe.dto.GameAnalysisResponseDto
import com.chessprobe.dto.GameAnalysisStatus
import com.chessprobe.service.GameAnalysisService
import com.chessprobe.service.auth.AuthenticatedPrincipal
import com.chessprobe.web.OptionalAuthenticatedPrincipal
import com.chessprobe.web.SessionAuthenticationFilter
import org.springframework.http.HttpHeaders
import org.springframework.http.HttpStatus
import org.springframework.http.ResponseEntity
import org.springframework.web.bind.annotation.PathVariable
import org.springframework.web.bind.annotation.PostMapping
import org.springframework.web.bind.annotation.RequestAttribute
import org.springframework.web.bind.annotation.RequestMapping
import org.springframework.web.bind.annotation.RestController
import java.util.UUID

/** On-demand per-game engine analysis. Requires a session (401 for guests) and the CSRF header. */
@RestController
@RequestMapping("/api/games")
class GameAnalysisController(
    private val gameAnalysisService: GameAnalysisService,
) {
    /**
     * Returns per-ply evaluations for game [id], synchronously running Stockfish on any position that has no
     * stored analysis yet and persisting the results. Any signed-in user may analyze any existing game.
     *
     * Returns 429 with `Retry-After: 5` and the evaluations that already exist when no engine capacity is
     * free (`CAPACITY_EXCEEDED`); 404 for an unknown game.
     */
    @PostMapping("/{id}/analyze")
    fun analyzeGame(
        @PathVariable id: UUID,
        @OptionalAuthenticatedPrincipal
        @RequestAttribute(name = SessionAuthenticationFilter.PRINCIPAL_ATTRIBUTE, required = false)
        principal: AuthenticatedPrincipal?,
    ): ResponseEntity<GameAnalysisResponseDto> {
        val response = gameAnalysisService.analyzeGame(id, principal)
        return if (response.analysisStatus == GameAnalysisStatus.CAPACITY_EXCEEDED) {
            ResponseEntity
                .status(HttpStatus.TOO_MANY_REQUESTS)
                .header(HttpHeaders.RETRY_AFTER, "5")
                .body(response)
        } else {
            ResponseEntity.ok(response)
        }
    }
}
