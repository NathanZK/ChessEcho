package com.chessprobe.controller

import com.chessprobe.dto.PuzzleAttemptCountResponse
import com.chessprobe.dto.PuzzleEventRequest
import com.chessprobe.service.PuzzleSubmissionService
import com.chessprobe.service.auth.AuthenticatedPrincipal
import org.springframework.http.ResponseEntity
import org.springframework.web.bind.annotation.GetMapping
import org.springframework.web.bind.annotation.PathVariable
import org.springframework.web.bind.annotation.PostMapping
import org.springframework.web.bind.annotation.RequestBody
import org.springframework.web.bind.annotation.RequestMapping
import org.springframework.web.bind.annotation.RequestParam
import org.springframework.web.bind.annotation.RestController
import java.util.UUID

@RestController
@RequestMapping("/api/puzzles")
class PuzzleEventController(
    private val submissionService: PuzzleSubmissionService,
) {
    @GetMapping("/{positionId}/attempt-count")
    fun count(
        @PathVariable positionId: UUID,
        @RequestParam accountId: UUID,
        @RequestParam playerColor: String,
        principal: AuthenticatedPrincipal,
    ): PuzzleAttemptCountResponse = submissionService.count(accountId, positionId, playerColor, principal)

    @PostMapping("/events")
    fun record(
        @RequestBody request: PuzzleEventRequest,
        principal: AuthenticatedPrincipal,
    ): ResponseEntity<*> {
        require((request.submissionId == null) == (request.submittedMove == null)) {
            "submissionId and submittedMove must be supplied together"
        }
        if (request.submissionId != null) {
            return ResponseEntity.accepted().body(submissionService.record(request, principal))
        }
        if (!submissionService.recordSchedulingEvent(request, principal)) {
            return ResponseEntity.notFound().build<Unit>()
        }
        return ResponseEntity.accepted().build<Unit>()
    }
}
