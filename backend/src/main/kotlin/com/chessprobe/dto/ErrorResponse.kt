package com.chessprobe.dto

/**
 * Error body returned by `GlobalExceptionHandler` for every mapped failure.
 *
 * @property error stable machine-readable code (for example `REGISTRATION_CONFLICT`).
 * @property details human-readable messages, such as one per failed validation constraint.
 */
data class ErrorResponse(
    val error: String,
    val details: List<String>,
)
