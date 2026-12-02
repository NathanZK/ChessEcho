package com.chessprobe.dto

/**
 * Body of `GET /api/similarity/preparation`: how far the account's stored dynamic continuations have got.
 *
 * [state] is `NOT_STARTED`, `RUNNING`, `READY` or `PARTLY_FAILED`. [preparedPositions] counts only positions with a
 * completed continuation; pending and failed ones are not prepared. [totalPositions] is the account's distinct
 * positions, so an account with no positions is `READY` at 0 of 0.
 */
data class PreparationProgressResponse(
    val state: String,
    val preparedPositions: Int,
    val totalPositions: Int,
)
