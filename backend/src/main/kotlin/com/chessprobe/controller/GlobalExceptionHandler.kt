package com.chessprobe.controller

import com.chessprobe.dto.ErrorResponse
import com.chessprobe.service.AccountConnectionLimitReachedException
import com.chessprobe.service.AccountNotFoundException
import com.chessprobe.service.AccountSelectionMismatchException
import com.chessprobe.service.AccountSelectionRequiredException
import com.chessprobe.service.ActiveImportJobException
import com.chessprobe.service.AnalysisNotTriggerableException
import com.chessprobe.service.ForbiddenAccountException
import com.chessprobe.service.PuzzleSubmissionConflictException
import com.chessprobe.service.auth.DuplicateRegistrationException
import com.chessprobe.service.auth.InvalidCredentialsException
import com.chessprobe.service.auth.TooManyAuthAttemptsException
import com.chessprobe.service.auth.UnauthenticatedException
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

@RestControllerAdvice
class GlobalExceptionHandler {
    @ExceptionHandler(PuzzleSubmissionConflictException::class)
    fun handlePuzzleSubmissionConflict(ex: PuzzleSubmissionConflictException): ResponseEntity<ErrorResponse> =
        ResponseEntity
            .status(HttpStatus.CONFLICT)
            .body(ErrorResponse(error = "PUZZLE_SUBMISSION_CONFLICT", details = listOf(requireNotNull(ex.message))))

    @ExceptionHandler(InvalidCredentialsException::class)
    fun handleInvalidCredentials(): ResponseEntity<ErrorResponse> =
        ResponseEntity
            .status(HttpStatus.UNAUTHORIZED)
            .body(ErrorResponse(error = "INVALID_CREDENTIALS", details = listOf("Invalid email or password")))

    @ExceptionHandler(TooManyAuthAttemptsException::class)
    fun handleTooManyAuthAttempts(): ResponseEntity<ErrorResponse> =
        ResponseEntity
            .status(HttpStatus.TOO_MANY_REQUESTS)
            .body(ErrorResponse(error = "TOO_MANY_AUTH_ATTEMPTS", details = listOf("Too many attempts; try again later")))

    @ExceptionHandler(DuplicateRegistrationException::class)
    fun handleDuplicateRegistration(): ResponseEntity<ErrorResponse> =
        ResponseEntity
            .status(HttpStatus.CONFLICT)
            .body(ErrorResponse(error = "REGISTRATION_CONFLICT", details = listOf("Email is already registered")))

    @ExceptionHandler(DataIntegrityViolationException::class)
    fun handleDataIntegrityViolation(): ResponseEntity<ErrorResponse> =
        ResponseEntity
            .status(HttpStatus.CONFLICT)
            .body(ErrorResponse(error = "REGISTRATION_CONFLICT", details = listOf("Email is already registered")))

    @ExceptionHandler(UnauthenticatedException::class)
    fun handleUnauthenticated(ex: UnauthenticatedException): ResponseEntity<ErrorResponse> =
        ResponseEntity
            .status(HttpStatus.UNAUTHORIZED)
            .body(ErrorResponse(error = "UNAUTHENTICATED", details = listOf(ex.message ?: "Authentication required")))

    @ExceptionHandler(CsrfException::class)
    fun handleCsrf(ex: CsrfException): ResponseEntity<ErrorResponse> =
        ResponseEntity
            .status(HttpStatus.FORBIDDEN)
            .body(ErrorResponse(error = "CSRF_FAILED", details = listOf(ex.message ?: "CSRF validation failed")))

    @ExceptionHandler(NoSuchElementException::class)
    fun handleNotFound(ex: NoSuchElementException): ResponseEntity<ErrorResponse> =
        ResponseEntity
            .status(HttpStatus.NOT_FOUND)
            .body(ErrorResponse(error = "NOT_FOUND", details = listOf(ex.message ?: "Resource not found")))

    @ExceptionHandler(AccountNotFoundException::class)
    fun handleAccountNotFound(ex: AccountNotFoundException): ResponseEntity<ErrorResponse> =
        ResponseEntity
            .status(HttpStatus.NOT_FOUND)
            .body(ErrorResponse(error = "ACCOUNT_NOT_FOUND", details = listOf(ex.message ?: "Account not found")))

    @ExceptionHandler(ForbiddenAccountException::class)
    fun handleForbidden(ex: ForbiddenAccountException): ResponseEntity<ErrorResponse> =
        ResponseEntity
            .status(HttpStatus.FORBIDDEN)
            .body(ErrorResponse(error = "FORBIDDEN", details = listOf(ex.message ?: "Forbidden")))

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

    @ExceptionHandler(AccountSelectionRequiredException::class)
    fun handleAccountSelectionRequired(ex: AccountSelectionRequiredException): ResponseEntity<ErrorResponse> =
        ResponseEntity
            .badRequest()
            .body(ErrorResponse(error = "ACCOUNT_SELECTION_REQUIRED", details = listOf(ex.message ?: "Account selection required")))

    @ExceptionHandler(AccountSelectionMismatchException::class)
    fun handleAccountSelectionMismatch(ex: AccountSelectionMismatchException): ResponseEntity<ErrorResponse> =
        ResponseEntity
            .badRequest()
            .body(ErrorResponse(error = "ACCOUNT_SELECTION_MISMATCH", details = listOf(ex.message ?: "Account selection mismatch")))

    @ExceptionHandler(ResponseStatusException::class)
    fun handleResponseStatusException(ex: ResponseStatusException): ResponseEntity<ErrorResponse> =
        ResponseEntity
            .status(ex.statusCode)
            .body(ErrorResponse(error = "VALIDATION_ERROR", details = listOf(ex.reason ?: "Invalid request")))

    @ExceptionHandler(IllegalArgumentException::class)
    fun handleBadRequest(ex: IllegalArgumentException): ResponseEntity<ErrorResponse> =
        ResponseEntity
            .status(HttpStatus.BAD_REQUEST)
            .body(ErrorResponse(error = "VALIDATION_ERROR", details = listOf(ex.message ?: "Invalid request parameter")))

    @ExceptionHandler(MethodArgumentNotValidException::class)
    fun handleValidationErrors(ex: MethodArgumentNotValidException): ResponseEntity<ErrorResponse> {
        val details = ex.bindingResult.fieldErrors.map { "${it.field}: ${it.defaultMessage}" }
        return ResponseEntity
            .badRequest()
            .body(ErrorResponse(error = "VALIDATION_ERROR", details = details))
    }

    @ExceptionHandler(MethodArgumentTypeMismatchException::class)
    fun handleTypeMismatch(ex: MethodArgumentTypeMismatchException): ResponseEntity<ErrorResponse> {
        val detail = ex.cause?.message ?: ex.message ?: "Invalid parameter value '${ex.value}'"
        return ResponseEntity
            .badRequest()
            .body(ErrorResponse(error = "VALIDATION_ERROR", details = listOf(detail)))
    }

    @ExceptionHandler(MissingServletRequestParameterException::class)
    fun handleMissingParameter(ex: MissingServletRequestParameterException): ResponseEntity<ErrorResponse> =
        ResponseEntity
            .badRequest()
            .body(ErrorResponse(error = "VALIDATION_ERROR", details = listOf(ex.message ?: "Missing required request parameter")))

    @ExceptionHandler(org.springframework.http.converter.HttpMessageNotReadableException::class)
    fun handleHttpMessageNotReadable(
        ex: org.springframework.http.converter.HttpMessageNotReadableException,
    ): ResponseEntity<ErrorResponse> =
        ResponseEntity
            .badRequest()
            .body(ErrorResponse(error = "VALIDATION_ERROR", details = listOf(ex.message ?: "Invalid request body")))

    @ExceptionHandler(ActiveImportJobException::class)
    fun handleActiveJobConflict(ex: ActiveImportJobException): ResponseEntity<ErrorResponse> =
        ResponseEntity
            .status(HttpStatus.CONFLICT)
            .body(ErrorResponse(error = "CONFLICT", details = listOf(ex.message ?: "Active job exists")))

    @ExceptionHandler(DiscoveryJobConflictException::class)
    fun handleDiscoveryJobConflict(ex: DiscoveryJobConflictException): ResponseEntity<ErrorResponse> =
        ResponseEntity
            .status(HttpStatus.CONFLICT)
            .body(ErrorResponse(error = "DISCOVERY_JOB_CONFLICT", details = listOf(ex.message ?: "Discovery job conflict")))

    @ExceptionHandler(AnalysisNotTriggerableException::class)
    fun handleAnalysisNotTriggerable(ex: AnalysisNotTriggerableException): ResponseEntity<ErrorResponse> =
        ResponseEntity
            .status(HttpStatus.CONFLICT)
            .body(ErrorResponse(error = "ANALYSIS_NOT_TRIGGERABLE", details = listOf(ex.message ?: "Analysis cannot be started")))
}
