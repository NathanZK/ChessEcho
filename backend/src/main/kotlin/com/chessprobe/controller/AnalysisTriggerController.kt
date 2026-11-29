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

data class AnalysisTriggerRequest(
    val jobId: UUID,
)

data class AnalysisTriggerResponse(
    val jobId: UUID,
    val status: String,
    val analysisStatus: String,
)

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
