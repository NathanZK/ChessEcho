package com.chessprobe.web

/** Thrown when the double-submit CSRF token is missing or does not match. Mapped to 403. */
class CsrfException(
    message: String = "CSRF validation failed",
) : RuntimeException(message)
