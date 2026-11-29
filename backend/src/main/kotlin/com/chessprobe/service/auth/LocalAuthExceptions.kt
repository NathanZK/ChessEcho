package com.chessprobe.service.auth

class DuplicateRegistrationException : RuntimeException()

class InvalidCredentialsException : RuntimeException()

/** Thrown when an endpoint requires an authenticated principal but none is present. Mapped to 401. */
class UnauthenticatedException(
    message: String = "Authentication required",
) : RuntimeException(message)

class TooManyAuthAttemptsException : RuntimeException()
