package com.chessprobe.domain

/**
 * Game speed categories used for filtering and decision-time thresholds; daily/correspondence games are not
 * represented.
 */
enum class TimeControl {
    RAPID,
    BLITZ,
    BULLET,
    CLASSICAL,
    ;

    /** Mapping of platform time-class strings to [TimeControl] via [fromExternal]. */
    companion object {
        /**
         * Maps a platform time class to a [TimeControl], case-insensitively; `STANDARD` maps to `CLASSICAL`.
         *
         * Returns `null` for a `null` or blank value, for `DAILY`/`CORRESPONDENCE`, and for any unrecognized value.
         */
        fun fromExternal(value: String?): TimeControl? {
            if (value.isNullOrBlank()) return null
            val normalized = value.trim().uppercase()
            return when (normalized) {
                "RAPID" -> RAPID
                "BLITZ" -> BLITZ
                "BULLET" -> BULLET
                "CLASSICAL", "STANDARD" -> CLASSICAL
                "DAILY", "CORRESPONDENCE" -> null
                else -> entries.find { it.name == normalized }
            }
        }
    }
}
