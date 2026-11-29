package com.chessprobe.domain

import com.fasterxml.jackson.annotation.JsonCreator

/** Supported external chess platforms; only Chess.com is supported. */
enum class Platform {
    CHESS_COM,
    ;

    /** Lenient JSON parsing of platform names via [fromJson]. */
    companion object {
        /**
         * Jackson entry point that matches [value] case-insensitively after trimming; throws
         * [IllegalArgumentException] for an unsupported platform.
         */
        @JvmStatic
        @JsonCreator
        fun fromJson(value: String): Platform =
            entries.firstOrNull { it.name.equals(value.trim(), ignoreCase = true) }
                ?: throw IllegalArgumentException("Unsupported platform: $value")
    }
}
