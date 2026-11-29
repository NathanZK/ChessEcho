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

/**
 * Records and counts the user's puzzle answers and scheduling events. Requires a session (401 for guests).
 * Any signed-in user may use any existing account (404 if unknown); counts and events are per user.
 */
@RestController
@RequestMapping("/api/puzzles")
class PuzzleEventController(
    private val submissionService: PuzzleSubmissionService,
) {
    /**
     * Returns how many SOLVED and FAILED answers the user has submitted for [positionId] as [playerColor]
     * (`WHITE` or `BLACK`, else 400) on [accountId]. 404 when the position never occurs in that account's
     * games for that colour.
     */
    @GetMapping("/{positionId}/attempt-count")
    fun count(
        @PathVariable positionId: UUID,
        @RequestParam accountId: UUID,
        @RequestParam playerColor: String,
        principal: AuthenticatedPrincipal,
    ): PuzzleAttemptCountResponse = submissionService.count(accountId, positionId, playerColor, principal)

    /**
     * Stores a puzzle event and returns 202; requires the CSRF header.
     *
     * With `submissionId` and `submittedMove` (both or neither, else 400) it is an idempotent SOLVED/FAILED
     * answer: a retry with the same answer returns the same receipt, and reusing the id for a different
     * answer gives 409 `PUZZLE_SUBMISSION_CONFLICT`. Without them it is a plain scheduling event, and the
     * response is an empty 404 when the position does not occur in the account's games for that colour.
     * A missing `accountId` gives 400 `ACCOUNT_SELECTION_REQUIRED`.
     */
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
