package com.chessprobe.controller

import com.chessprobe.dto.ImportGamesRequest
import com.chessprobe.dto.ImportJobResponse
import com.chessprobe.dto.JobStatusResponse
import com.chessprobe.service.AccountOwnershipService
import com.chessprobe.service.GameImportService
import com.chessprobe.service.ImportJobStatusService
import com.chessprobe.service.auth.AuthenticatedPrincipal
import com.chessprobe.web.OptionalAuthenticatedPrincipal
import com.chessprobe.web.SessionAuthenticationFilter
import jakarta.validation.Valid
import org.springframework.http.HttpStatus
import org.springframework.http.ResponseEntity
import org.springframework.web.bind.annotation.GetMapping
import org.springframework.web.bind.annotation.PathVariable
import org.springframework.web.bind.annotation.PostMapping
import org.springframework.web.bind.annotation.RequestAttribute
import org.springframework.web.bind.annotation.RequestBody
import org.springframework.web.bind.annotation.RequestMapping
import org.springframework.web.bind.annotation.RestController
import java.util.UUID

/**
 * Starts Chess.com game imports and reports import job status. Guests may import by platform/username;
 * signed-in users must import by `accountId` into an account they are connected to.
 */
@RestController
@RequestMapping("/api")
class GameImportController(
    private val gameImportService: GameImportService,
    private val importJobStatusService: ImportJobStatusService,
    private val accountOwnershipService: AccountOwnershipService? = null,
) {
    /**
     * Initiates an asynchronous game import job for the requested player and platform.
     * Returns 202 Accepted with the job ID. When the account already has an active import, that job is returned
     * instead (with its own period, time controls and colour) and `adopted` is true.
     * 404 `PLAYER_NOT_FOUND` / 503 `CHESS_COM_UNAVAILABLE` when a new guest account's player cannot be confirmed.
     */
    @PostMapping("/games/import")
    fun importGames(
        @OptionalAuthenticatedPrincipal
        @RequestAttribute(name = SessionAuthenticationFilter.PRINCIPAL_ATTRIBUTE, required = false)
        principal: AuthenticatedPrincipal?,
        @Valid @RequestBody request: ImportGamesRequest,
    ): ResponseEntity<ImportJobResponse> {
        val start =
            gameImportService.startImportJob(request, principal)
                ?: when {
                    request.isAuthenticatedForm() && request.normalizedUsername() != null ->
                        throw com.chessprobe.service.AccountSelectionMismatchException()
                    accountOwnershipService == null ->
                        throw com.chessprobe.service.AccountSelectionRequiredException()
                    else -> throw com.chessprobe.service.AccountNotFoundException("Import job could not be created")
                }
        if (!start.adopted) gameImportService.executeImportJob(start.job.id)
        return ResponseEntity
            .status(HttpStatus.ACCEPTED)
            .body(start.job.toImportJobResponse(start.adopted))
    }

    /**
     * Retrieves current status and metrics for an import job by ID.
     */
    @GetMapping("/jobs/{id}")
    fun getJobStatus(
        @PathVariable id: UUID,
        @OptionalAuthenticatedPrincipal
        @RequestAttribute(name = SessionAuthenticationFilter.PRINCIPAL_ATTRIBUTE, required = false)
        principal: AuthenticatedPrincipal?,
    ): ResponseEntity<JobStatusResponse> {
        val job = importJobStatusService.findJob(id)
        if (accountOwnershipService != null) {
            try {
                job.validateConfiguration()
            } catch (_: IllegalArgumentException) {
                throw com.chessprobe.service.AccountNotFoundException("Import job is not resolvable")
            }
            if (!job.isReady()) {
                throw com.chessprobe.service.AccountNotFoundException("Import job is unresolved")
            }
            accountOwnershipService.authorizeJobRead(job, principal)
        }
        return ResponseEntity.ok(
            JobStatusResponse(
                jobId = job.id,
                status = job.status,
                gamesImported = job.gamesImported,
                gamesSkipped = job.gamesSkipped,
                gamesProcessed = job.gamesProcessed,
                gamesFound = job.gamesFound,
                failureReason = job.failureReason,
                analysisStatus = job.analysisStatus,
                accountId = job.chessAccount?.id,
                platform = job.chessAccount?.platform,
                username = job.chessAccount?.username,
                fromDate = job.fromDate,
                toDate = job.toDate,
                timeControls = job.timeControlsCsv?.split(','),
                playerColor = job.playerColor,
                multiPv = job.analysisMultiPv,
                configurationState = job.configurationState.takeIf { job.chessAccount != null },
                derivedStatus = importJobStatusService.derivedStatusFor(job),
                maxEligibleGames = job.maxEligibleGames,
                eligibleGamesSelected = job.maxEligibleGames?.let { job.eligibleGamesSelected },
            ),
        )
    }

    private fun com.chessprobe.domain.AsyncJob.toImportJobResponse(adopted: Boolean): ImportJobResponse =
        ImportJobResponse(
            jobId = id,
            status = status,
            accountId = chessAccount?.id,
            platform = chessAccount?.platform,
            username = chessAccount?.username,
            fromDate = fromDate,
            toDate = toDate,
            timeControls = timeControlsCsv?.split(','),
            playerColor = playerColor,
            multiPv = analysisMultiPv,
            configurationState = configurationState.takeIf { chessAccount != null },
            derivedStatus = importJobStatusService.derivedStatusFor(this),
            maxEligibleGames = maxEligibleGames,
            adopted = adopted,
        )
}
