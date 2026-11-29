package com.chessprobe.config

import com.chessprobe.domain.PlayerColor
import org.springframework.core.convert.converter.Converter
import org.springframework.stereotype.Component

/**
 * Binds `playerColor` request parameters case-insensitively (`WHITE`, `BLACK` or `BOTH`). An unknown
 * value throws [IllegalArgumentException], which Spring reports as a parameter type mismatch.
 */
@Component
class StringToPlayerColorConverter : Converter<String, PlayerColor> {
    override fun convert(source: String): PlayerColor {
        val trimmed = source.trim()
        return try {
            PlayerColor.valueOf(trimmed.uppercase())
        } catch (e: IllegalArgumentException) {
            throw IllegalArgumentException("Invalid playerColor '$source'. Must be WHITE, BLACK, or BOTH.", e)
        }
    }
}
