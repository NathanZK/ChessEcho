package com.chessprobe.controller

import com.chessprobe.service.AnalysisTriggerService
import com.chessprobe.service.auth.AuthenticatedPrincipal
import com.chessprobe.web.OptionalAuthenticatedPrincipal
import com.chessprobe.web.SessionAuthenticationFilter
import org.springframework.http.HttpStatus
import org.springframework.http.ResponseEntity
import org.springframework.web.bind.annotation.PostMapping
import org.springframework.web.bind.annotation.RequestAttribute
import org.springframework.web.bind.annotation.RequestBody
import org.springframework.web.bind.annotation.RequestMapping
import org.springframework.web.bind.annotation.RestController
import java.util.UUID

/**
 * Body of `POST /api/analysis/trigger`.
 *
 * @property jobId Import job whose account's positions are analyzed; the job must have completed.
 */
data class AnalysisTriggerRequest(
    val jobId: UUID,
)

/**
 * Job state right after a successful trigger.
 *
 * @property jobId The triggered import job; poll it for the analysis outcome.
 * @property status Import status; always `COMPLETED` here.
 * @property analysisStatus Always `ANALYZING` here; later `COMPLETED` or `FAILED`.
 */
data class AnalysisTriggerResponse(
    val jobId: UUID,
    val status: String,
    val analysisStatus: String,
)

/**
 * Starts engine analysis for an import job. Guests may trigger only guest jobs; a job owned by a user
 * requires that user's session (401 without a session, 403 for another user). Requires the CSRF header.
 */
@RestController
@RequestMapping("/api/analysis")
class AnalysisTriggerController(
    private val analysisTriggerService: AnalysisTriggerService,
) {
    /**
     * Starts Stockfish analysis for a completed import job. Returns 202 once the job is
     * ANALYZING; poll `GET /api/jobs/{id}` for `analysisStatus` until COMPLETED or FAILED.
     */
    @PostMapping("/trigger")
    fun trigger(
        @OptionalAuthenticatedPrincipal
        @RequestAttribute(name = SessionAuthenticationFilter.PRINCIPAL_ATTRIBUTE, required = false)
        principal: AuthenticatedPrincipal?,
        @RequestBody request: AnalysisTriggerRequest,
    ): ResponseEntity<AnalysisTriggerResponse> {
        val job = analysisTriggerService.claim(request.jobId, principal)
        analysisTriggerService.runAnalysis(job.id, checkNotNull(job.workerToken))
        return ResponseEntity
            .status(HttpStatus.ACCEPTED)
            .body(AnalysisTriggerResponse(job.id, job.status, job.analysisStatus))
    }
}
