package com.chessprobe.domain.continuation

enum class SearchStatus {
    COMPLETED,
    INTERRUPTED,
    FAILED,
}

data class PrincipalVariation(
    val rank: Int,
    val moves: List<String>,
    val achievedDepth: Int,
)

data class ContinuationResult(
    val status: SearchStatus,
    val achievedDepth: Int,
    val principalVariations: List<PrincipalVariation>,
)
