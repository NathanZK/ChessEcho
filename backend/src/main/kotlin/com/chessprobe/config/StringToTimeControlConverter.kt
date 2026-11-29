package com.chessprobe.config

import com.chessprobe.domain.TimeControl
import org.springframework.core.convert.converter.Converter
import org.springframework.stereotype.Component

/**
 * Binds `timeControl` request parameters through [TimeControl.fromExternal] (case-insensitive;
 * `STANDARD` maps to `CLASSICAL`). Values with no supported mapping, including `DAILY` and
 * `CORRESPONDENCE`, throw [IllegalArgumentException], which Spring reports as a parameter type
 * mismatch.
 */
@Component
class StringToTimeControlConverter : Converter<String, TimeControl> {
    override fun convert(source: String): TimeControl =
        TimeControl.fromExternal(source)
            ?: throw IllegalArgumentException("Invalid timeControl '$source'. Supported timeControls: RAPID, BLITZ, BULLET, CLASSICAL.")
}
