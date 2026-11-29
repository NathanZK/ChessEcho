package com.chessprobe.dto

import jakarta.validation.constraints.NotBlank
import jakarta.validation.constraints.Size

/** Body of `POST /api/login`; wrong credentials are answered with `INVALID_CREDENTIALS`. */
data class LoginRequest(
    @field:NotBlank(message = "email must not be blank")
    @field:Size(max = 254, message = "email must not exceed 254 characters")
    val email: String = "",
    @field:NotBlank(message = "password must not be blank")
    val password: String = "",
)
