package com.chessprobe.config

import com.chessprobe.domain.Platform
import org.springframework.core.convert.converter.Converter
import org.springframework.stereotype.Component

/**
 * Binds `platform` request parameters case-insensitively, also accepting `chessdotcom` and
 * `chess.com` for [Platform.CHESS_COM]. An unknown value throws [IllegalArgumentException], which
 * Spring reports as a parameter type mismatch.
 */
@Component
class StringToPlatformConverter : Converter<String, Platform> {
    override fun convert(source: String): Platform {
        val trimmed = source.trim().uppercase()
        val normalized =
            when (trimmed) {
                "CHESSDOTCOM", "CHESS.COM" -> "CHESS_COM"
                else -> trimmed
            }
        return try {
            Platform.valueOf(normalized)
        } catch (e: IllegalArgumentException) {
            throw IllegalArgumentException("Invalid platform '$source'. Supported platforms: CHESS_COM.", e)
        }
    }
}
