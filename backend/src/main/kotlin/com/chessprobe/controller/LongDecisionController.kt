package com.chessprobe.controller

import com.chessprobe.domain.DecisionSeverity
import com.chessprobe.domain.TimeControl
import com.chessprobe.dto.LongDecisionPageResponse
import com.chessprobe.service.LongDecisionService
import com.chessprobe.service.auth.AuthenticatedPrincipal
import org.springframework.http.HttpStatus
import org.springframework.web.bind.annotation.GetMapping
import org.springframework.web.bind.annotation.RequestMapping
import org.springframework.web.bind.annotation.RequestParam
import org.springframework.web.bind.annotation.RestController
import org.springframework.web.server.ResponseStatusException
import java.util.UUID

/** Finds moves where the player thought for a long time. Requires a session (401 for guests). */
@RestController
@RequestMapping("/api/positions")
class LongDecisionController(
    private val longDecisionService: LongDecisionService,
) {
    /**
     * Returns one page of [accountId]'s long thinks, most severe first. Only the user connected to the account
     * may read it.
     *
     * Omit [timeControl] for all speeds. At least one filter is required: [minSeverity] (`MINOR`,
     * `SIGNIFICANT` or `CRITICAL`; that band or worse for each decision's own speed), [minDurationSeconds]
     * (seconds, >= 0; wins over [thresholdSeconds]) or [thresholdSeconds] (seconds, > 0). [size] is clamped to
     * 1..100. 400 `VALIDATION_ERROR` for a missing filter, out-of-range value or negative [page]; 403 for an
     * account the user is not connected to; 404 for an unknown account.
     */
    @GetMapping("/long-decisions")
    fun getLongDecisions(
        @RequestParam accountId: UUID,
        @RequestParam(required = false) timeControl: TimeControl?,
        @RequestParam(required = false) minDurationSeconds: Int?,
        @RequestParam(required = false) thresholdSeconds: Int?,
        @RequestParam(required = false) minSeverity: DecisionSeverity?,
        @RequestParam(defaultValue = "0") page: Int,
        @RequestParam(defaultValue = "20") size: Int,
        principal: AuthenticatedPrincipal,
    ): LongDecisionPageResponse {
        if (minDurationSeconds == null && thresholdSeconds == null && minSeverity == null) {
            throw ResponseStatusException(
                HttpStatus.BAD_REQUEST,
                "At least one of minSeverity, minDurationSeconds, or thresholdSeconds is required",
            )
        }
        return longDecisionService.findLongDecisions(
            accountId = accountId,
            timeControl = timeControl,
            minDurationSeconds = minDurationSeconds,
            thresholdSeconds = thresholdSeconds,
            minSeverity = minSeverity,
            page = page,
            size = size,
            principal = principal,
        )
    }
}
