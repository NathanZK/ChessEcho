package com.chessprobe.domain

/**
 * Classification of a position cluster by how many distinct games its occurrences come from.
 *
 * `RECURRING_WEAKNESS` means occurrences from at least two games; `SINGLE_GAME_PATTERN` means all occurrences come
 * from one game. Only recurring weaknesses are reported by recurring-weakness discovery.
 */
enum class CommunityPatternClassification {
    RECURRING_WEAKNESS,
    SINGLE_GAME_PATTERN,
}
