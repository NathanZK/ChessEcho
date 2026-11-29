package com.chessprobe.service.auth

/** The email is already registered (also raised when a concurrent registration wins); mapped to 409. */
class DuplicateRegistrationException : RuntimeException()

/**
 * Unknown email or wrong password; deliberately carries no detail so the two cases look identical. Mapped to
 * 401.
 */
class InvalidCredentialsException : RuntimeException()

/** Thrown when an endpoint requires an authenticated principal but none is present. Mapped to 401. */
class UnauthenticatedException(
    message: String = "Authentication required",
) : RuntimeException(message)

/** Thrown by `AuthRateLimiter` when a register or login attempt exceeds its window limit. Mapped to 429. */
class TooManyAuthAttemptsException : RuntimeException()
