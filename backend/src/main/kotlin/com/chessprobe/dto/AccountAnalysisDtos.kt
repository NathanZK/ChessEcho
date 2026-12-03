package com.chessprobe.dto

import com.chessprobe.domain.Platform
import com.fasterxml.jackson.annotation.JsonInclude
import java.util.UUID

/** Where the analysis of an account's positions stands. */
enum class AccountAnalysisState {
    /** No game imported. */
    NO_GAMES,

    /** Games imported, no eligible position analysed. */
    NOT_ANALYSED,

    /** A job is running or waiting for the account's other analysis. */
    RUNNING,

    /** A job ended without finishing: restart or engine failure. */
    STOPPED,

    /** A job ran out of engine capacity. */
    PARTLY_ANALYSED,

    /** Nothing from the last run is missing; newer games may still hold unanalysed positions. */
    ANALYSED,
}

/**
 * Body of `/api/analysis/status` and `/api/analysis/start`; `null` fields are omitted. [positionsAnalysed] of
 * [positionsTotal] queued positions are given with RUNNING, STOPPED and PARTLY_ANALYSED. [newGamesSinceAnalysis],
 * given in every other state too, counts games holding an eligible position without analysis. [accessToken] is set
 * only on a guest's start.
 */
@JsonInclude(JsonInclude.Include.NON_NULL)
data class AccountAnalysisResponse(
    val state: AccountAnalysisState,
    val positionsAnalysed: Int? = null,
    val positionsTotal: Int? = null,
    val newGamesSinceAnalysis: Int? = null,
    val accessToken: String? = null,
)

/**
 * Body of `POST /api/analysis/start`: [accountId] when signed in, [username] (and optionally [platform]) as a guest.
 */
data class AccountAnalysisStartRequest(
    val accountId: UUID? = null,
    val username: String? = null,
    val platform: Platform? = null,
)
