package com.chessprobe.controller

import com.chessprobe.domain.PlayerColor
import com.chessprobe.dto.ProgressResponse
import com.chessprobe.service.AccountSelectionRequiredException
import com.chessprobe.service.ProgressService
import com.chessprobe.service.auth.AuthenticatedPrincipal
import org.springframework.web.bind.annotation.GetMapping
import org.springframework.web.bind.annotation.PathVariable
import org.springframework.web.bind.annotation.RequestMapping
import org.springframework.web.bind.annotation.RequestParam
import org.springframework.web.bind.annotation.RestController
import java.util.UUID

/** Per-user practice progress on a position. Requires a session (401 for guests). */
@RestController
@RequestMapping("/api/positions")
class ProgressController(
    private val progressService: ProgressService,
) {
    /**
     * Compares the user's mistake rate as [playerColor] at [positionId] before and after each time they
     * solved it as a puzzle. A move counts as a mistake when it loses at least [minEvalLoss] pawns.
     *
     * [accountId] is required (400 `ACCOUNT_SELECTION_REQUIRED` when missing) and must be connected to the
     * user (404 otherwise, also for an unknown account). 400 `VALIDATION_ERROR` when [minEvalLoss] is not
     * positive.
     */
    @GetMapping("/{positionId}/progress")
    fun getProgress(
        @PathVariable positionId: UUID,
        @RequestParam(required = false) accountId: UUID?,
        @RequestParam playerColor: PlayerColor,
        @RequestParam minEvalLoss: Double,
        principal: AuthenticatedPrincipal,
    ): ProgressResponse =
        progressService.getProgress(
            positionId,
            playerColor,
            accountId ?: throw AccountSelectionRequiredException(),
            principal,
            minEvalLoss,
        )
}
