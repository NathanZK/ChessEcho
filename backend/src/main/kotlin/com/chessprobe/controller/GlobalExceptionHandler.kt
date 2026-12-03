package com.chessprobe.controller

import com.chessprobe.dto.ErrorResponse
import com.chessprobe.service.AccountConnectionLimitReachedException
import com.chessprobe.service.AccountNotFoundException
import com.chessprobe.service.AccountSelectionMismatchException
import com.chessprobe.service.AccountSelectionRequiredException
import com.chessprobe.service.ActiveImportJobException
import com.chessprobe.service.AnalysisNotTriggerableException
import com.chessprobe.service.ChessComUnavailableException
import com.chessprobe.service.ForbiddenAccountException
import com.chessprobe.service.PlayerNotFoundException
import com.chessprobe.service.PuzzleSubmissionConflictException
import com.chessprobe.service.auth.DuplicateRegistrationException
import com.chessprobe.service.auth.InvalidCredentialsException
import com.chessprobe.service.auth.TooManyAuthAttemptsException
import com.chessprobe.service.auth.UnauthenticatedException
import com.chessprobe.service.weakness.ClusterSupersededException
import com.chessprobe.service.weakness.DiscoveryJobConflictException
import com.chessprobe.web.CsrfException
import org.springframework.dao.DataIntegrityViolationException
import org.springframework.http.HttpStatus
import org.springframework.http.ResponseEntity
import org.springframework.web.bind.MethodArgumentNotValidException
import org.springframework.web.bind.MissingServletRequestParameterException
import org.springframework.web.bind.annotation.ExceptionHandler
import org.springframework.web.bind.annotation.RestControllerAdvice
import org.springframework.web.method.annotation.MethodArgumentTypeMismatchException
import org.springframework.web.server.ResponseStatusException

/**
 * Maps exceptions escaping any controller to an HTTP status and an [ErrorResponse] whose `error` is a
 * stable machine-readable code and whose `details` carry human-readable messages. Exceptions with no
 * handler here fall through to Spring's default handling: framework exceptions keep their standard status
 * (405, 415, 406, ...) and anything else becomes 500, without an [ErrorResponse] body.
 */
@RestControllerAdvice
class GlobalExceptionHandler {
    /** 409 `PUZZLE_SUBMISSION_CONFLICT` when a submission id is reused with a different attempt payload. */
    @ExceptionHandler(PuzzleSubmissionConflictException::class)
    fun handlePuzzleSubmissionConflict(ex: PuzzleSubmissionConflictException): ResponseEntity<ErrorResponse> =
        ResponseEntity
            .status(HttpStatus.CONFLICT)
            .body(ErrorResponse(error = "PUZZLE_SUBMISSION_CONFLICT", details = listOf(requireNotNull(ex.message))))

    /**
     * 401 `INVALID_CREDENTIALS` with a fixed message, so an unknown email and a wrong password are
     * indistinguishable to the client.
     */
    @ExceptionHandler(InvalidCredentialsException::class)
    fun handleInvalidCredentials(): ResponseEntity<ErrorResponse> =
        ResponseEntity
            .status(HttpStatus.UNAUTHORIZED)
            .body(ErrorResponse(error = "INVALID_CREDENTIALS", details = listOf("Invalid email or password")))

    /** 429 `TOO_MANY_AUTH_ATTEMPTS` when the auth rate limiter rejects a login or registration attempt. */
    @ExceptionHandler(TooManyAuthAttemptsException::class)
    fun handleTooManyAuthAttempts(): ResponseEntity<ErrorResponse> =
        ResponseEntity
            .status(HttpStatus.TOO_MANY_REQUESTS)
            .body(ErrorResponse(error = "TOO_MANY_AUTH_ATTEMPTS", details = listOf("Too many attempts; try again later")))

    /** 409 `REGISTRATION_CONFLICT` ("Email is already registered"). */
    @ExceptionHandler(DuplicateRegistrationException::class)
    fun handleDuplicateRegistration(): ResponseEntity<ErrorResponse> =
        ResponseEntity
            .status(HttpStatus.CONFLICT)
            .body(ErrorResponse(error = "REGISTRATION_CONFLICT", details = listOf("Email is already registered")))

    /**
     * 409 `REGISTRATION_CONFLICT` ("Email is already registered") for any uncaught constraint violation,
     * not only duplicate registrations; the database message is never exposed.
     */
    @ExceptionHandler(DataIntegrityViolationException::class)
    fun handleDataIntegrityViolation(): ResponseEntity<ErrorResponse> =
        ResponseEntity
            .status(HttpStatus.CONFLICT)
            .body(ErrorResponse(error = "REGISTRATION_CONFLICT", details = listOf("Email is already registered")))

    /** 401 `UNAUTHENTICATED` when an endpoint needs a session principal and the request has none. */
    @ExceptionHandler(UnauthenticatedException::class)
    fun handleUnauthenticated(ex: UnauthenticatedException): ResponseEntity<ErrorResponse> =
        ResponseEntity
            .status(HttpStatus.UNAUTHORIZED)
            .body(ErrorResponse(error = "UNAUTHENTICATED", details = listOf(ex.message ?: "Authentication required")))

    /** 403 `CSRF_FAILED` when the double-submit CSRF header is missing or does not match the cookie. */
    @ExceptionHandler(CsrfException::class)
    fun handleCsrf(ex: CsrfException): ResponseEntity<ErrorResponse> =
        ResponseEntity
            .status(HttpStatus.FORBIDDEN)
            .body(ErrorResponse(error = "CSRF_FAILED", details = listOf(ex.message ?: "CSRF validation failed")))

    /** 404 `NOT_FOUND`, with the exception message as the detail. */
    @ExceptionHandler(NoSuchElementException::class)
    fun handleNotFound(ex: NoSuchElementException): ResponseEntity<ErrorResponse> =
        ResponseEntity
            .status(HttpStatus.NOT_FOUND)
            .body(ErrorResponse(error = "NOT_FOUND", details = listOf(ex.message ?: "Resource not found")))

    /** 404 `CLUSTER_SUPERSEDED` when a rebuild replaced the requested cluster, so the client can reload the library. */
    @ExceptionHandler(ClusterSupersededException::class)
    fun handleClusterSuperseded(ex: ClusterSupersededException): ResponseEntity<ErrorResponse> =
        ResponseEntity
            .status(HttpStatus.NOT_FOUND)
            .body(ErrorResponse(error = "CLUSTER_SUPERSEDED", details = listOf(requireNotNull(ex.message))))

    /** 404 `ACCOUNT_NOT_FOUND`. */
    @ExceptionHandler(AccountNotFoundException::class)
    fun handleAccountNotFound(ex: AccountNotFoundException): ResponseEntity<ErrorResponse> =
        ResponseEntity
            .status(HttpStatus.NOT_FOUND)
            .body(ErrorResponse(error = "ACCOUNT_NOT_FOUND", details = listOf(ex.message ?: "Account not found")))

    /** 404 `PLAYER_NOT_FOUND` when Chess.com has no player of the requested name. */
    @ExceptionHandler(PlayerNotFoundException::class)
    fun handlePlayerNotFound(ex: PlayerNotFoundException): ResponseEntity<ErrorResponse> =
        ResponseEntity
            .status(HttpStatus.NOT_FOUND)
            .body(ErrorResponse(error = "PLAYER_NOT_FOUND", details = listOf("Chess.com has no player called ${ex.username}.")))

    /** 503 `CHESS_COM_UNAVAILABLE` when Chess.com cannot be reached to confirm the player; the cause is not exposed. */
    @ExceptionHandler(ChessComUnavailableException::class)
    fun handleChessComUnavailable(): ResponseEntity<ErrorResponse> =
        ResponseEntity
            .status(HttpStatus.SERVICE_UNAVAILABLE)
            .body(ErrorResponse(error = "CHESS_COM_UNAVAILABLE", details = listOf("Chess.com did not answer. Try again in a few minutes.")))

    /** 403 `FORBIDDEN` when the principal is not connected to the requested chess account or job. */
    @ExceptionHandler(ForbiddenAccountException::class)
    fun handleForbidden(ex: ForbiddenAccountException): ResponseEntity<ErrorResponse> =
        ResponseEntity
            .status(HttpStatus.FORBIDDEN)
            .body(ErrorResponse(error = "FORBIDDEN", details = listOf(ex.message ?: "Forbidden")))

    /** 409 `ACCOUNT_CONNECTION_LIMIT_REACHED` when the user already has a different chess account connected. */
    @ExceptionHandler(AccountConnectionLimitReachedException::class)
    fun handleAccountConnectionLimit(ex: AccountConnectionLimitReachedException): ResponseEntity<ErrorResponse> =
        ResponseEntity
            .status(HttpStatus.CONFLICT)
            .body(
                ErrorResponse(
                    error = "ACCOUNT_CONNECTION_LIMIT_REACHED",
                    details = listOf(ex.message ?: "Account connection limit reached"),
                ),
            )

    /** 400 `ACCOUNT_SELECTION_REQUIRED` when an authenticated caller selects by platform/username instead of `accountId`. */
    @ExceptionHandler(AccountSelectionRequiredException::class)
    fun handleAccountSelectionRequired(ex: AccountSelectionRequiredException): ResponseEntity<ErrorResponse> =
        ResponseEntity
            .badRequest()
            .body(ErrorResponse(error = "ACCOUNT_SELECTION_REQUIRED", details = listOf(ex.message ?: "Account selection required")))

    /** 400 `ACCOUNT_SELECTION_MISMATCH` when the platform or username sent with `accountId` does not match it. */
    @ExceptionHandler(AccountSelectionMismatchException::class)
    fun handleAccountSelectionMismatch(ex: AccountSelectionMismatchException): ResponseEntity<ErrorResponse> =
        ResponseEntity
            .badRequest()
            .body(ErrorResponse(error = "ACCOUNT_SELECTION_MISMATCH", details = listOf(ex.message ?: "Account selection mismatch")))

    /** Keeps the exception's own status; the body is `VALIDATION_ERROR` with its reason, whatever the status. */
    @ExceptionHandler(ResponseStatusException::class)
    fun handleResponseStatusException(ex: ResponseStatusException): ResponseEntity<ErrorResponse> =
        ResponseEntity
            .status(ex.statusCode)
            .body(ErrorResponse(error = "VALIDATION_ERROR", details = listOf(ex.reason ?: "Invalid request")))

    /** 400 `VALIDATION_ERROR` for `require` failures and other [IllegalArgumentException]s, with the message. */
    @ExceptionHandler(IllegalArgumentException::class)
    fun handleBadRequest(ex: IllegalArgumentException): ResponseEntity<ErrorResponse> =
        ResponseEntity
            .status(HttpStatus.BAD_REQUEST)
            .body(ErrorResponse(error = "VALIDATION_ERROR", details = listOf(ex.message ?: "Invalid request parameter")))

    /** 400 `VALIDATION_ERROR` with one `field: message` detail per failed bean-validation constraint. */
    @ExceptionHandler(MethodArgumentNotValidException::class)
    fun handleValidationErrors(ex: MethodArgumentNotValidException): ResponseEntity<ErrorResponse> {
        val details = ex.bindingResult.fieldErrors.map { "${it.field}: ${it.defaultMessage}" }
        return ResponseEntity
            .badRequest()
            .body(ErrorResponse(error = "VALIDATION_ERROR", details = details))
    }

    /**
     * 400 `VALIDATION_ERROR` when a path or query value cannot be converted; the detail is the converter's
     * message when there is one (for example the supported values of an enum parameter).
     */
    @ExceptionHandler(MethodArgumentTypeMismatchException::class)
    fun handleTypeMismatch(ex: MethodArgumentTypeMismatchException): ResponseEntity<ErrorResponse> {
        val detail = ex.cause?.message ?: ex.message ?: "Invalid parameter value '${ex.value}'"
        return ResponseEntity
            .badRequest()
            .body(ErrorResponse(error = "VALIDATION_ERROR", details = listOf(detail)))
    }

    /** 400 `VALIDATION_ERROR` naming the missing required query parameter. */
    @ExceptionHandler(MissingServletRequestParameterException::class)
    fun handleMissingParameter(ex: MissingServletRequestParameterException): ResponseEntity<ErrorResponse> =
        ResponseEntity
            .badRequest()
            .body(ErrorResponse(error = "VALIDATION_ERROR", details = listOf(ex.message ?: "Missing required request parameter")))

    /** 400 `VALIDATION_ERROR` for a missing or malformed JSON request body. */
    @ExceptionHandler(org.springframework.http.converter.HttpMessageNotReadableException::class)
    fun handleHttpMessageNotReadable(
        ex: org.springframework.http.converter.HttpMessageNotReadableException,
    ): ResponseEntity<ErrorResponse> =
        ResponseEntity
            .badRequest()
            .body(ErrorResponse(error = "VALIDATION_ERROR", details = listOf(ex.message ?: "Invalid request body")))

    /** 409 `CONFLICT` when an import job is already active for the account. */
    @ExceptionHandler(ActiveImportJobException::class)
    fun handleActiveJobConflict(ex: ActiveImportJobException): ResponseEntity<ErrorResponse> =
        ResponseEntity
            .status(HttpStatus.CONFLICT)
            .body(ErrorResponse(error = "CONFLICT", details = listOf(ex.message ?: "Active job exists")))

    /**
     * 409 `DISCOVERY_JOB_CONFLICT` when a discovery trigger finds another active job for the account that
     * cannot be pre-empted. (Cancelling a finished job is not a conflict; it returns the terminal state.)
     */
    @ExceptionHandler(DiscoveryJobConflictException::class)
    fun handleDiscoveryJobConflict(ex: DiscoveryJobConflictException): ResponseEntity<ErrorResponse> =
        ResponseEntity
            .status(HttpStatus.CONFLICT)
            .body(ErrorResponse(error = "DISCOVERY_JOB_CONFLICT", details = listOf(ex.message ?: "Discovery job conflict")))

    /** 409 `ANALYSIS_ALREADY_RUNNING` for a guest without the access token while the account has a job. */
    @ExceptionHandler(com.chessprobe.service.AnalysisAlreadyRunningException::class)
    fun handleAnalysisAlreadyRunning(ex: com.chessprobe.service.AnalysisAlreadyRunningException): ResponseEntity<ErrorResponse> =
        ResponseEntity
            .status(HttpStatus.CONFLICT)
            .body(ErrorResponse(error = "ANALYSIS_ALREADY_RUNNING", details = listOf(requireNotNull(ex.message))))

    /** 409 `ANALYSIS_NOT_TRIGGERABLE` when the import job has not completed or analysis is already running. */
    @ExceptionHandler(AnalysisNotTriggerableException::class)
    fun handleAnalysisNotTriggerable(ex: AnalysisNotTriggerableException): ResponseEntity<ErrorResponse> =
        ResponseEntity
            .status(HttpStatus.CONFLICT)
            .body(ErrorResponse(error = "ANALYSIS_NOT_TRIGGERABLE", details = listOf(ex.message ?: "Analysis cannot be started")))
}
