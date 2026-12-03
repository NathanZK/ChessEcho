package com.chessprobe.dto

import com.chessprobe.domain.ImportFailureReason
import com.fasterxml.jackson.annotation.JsonInclude
import java.util.UUID

/**
 * Body of the 202 response to `POST /api/games/import`: the queued job and the options captured on it.
 *
 * Null fields are omitted. The account fields and [configurationState] are absent when the job has no resolved
 * chess account.
 */
@JsonInclude(JsonInclude.Include.NON_NULL)
data class ImportJobResponse(
    val jobId: UUID,
    val status: String,
    val accountId: UUID? = null,
    val platform: String? = null,
    val username: String? = null,
    val fromDate: String? = null,
    val toDate: String? = null,
    val timeControls: List<String>? = null,
    val playerColor: String? = null,
    val multiPv: Int? = null,
    val configurationState: String? = null,
    /**
     * Derived position/occurrence processing status for the archives this job
     * requested, or absent when the request covers no durable archive unit yet
     * (for example a current-month-only import, whose derived outcome is carried
     * by `status`). See `GameImportController.derivedStatusFor`.
     */
    val derivedStatus: String? = null,
    val maxEligibleGames: Int? = null,
    /**
     * Whether this start request joined an import that was already running for the account (`true`) or created a
     * new one (`false`). It describes the request, not the job, so `GET /api/jobs/{id}` does not carry it. The other
     * fields are the existing job's, which may differ from what this request asked for.
     */
    val adopted: Boolean = false,
)

/**
 * Body of `GET /api/jobs/{id}`: an import job's status, counters and captured options.
 *
 * Null fields are omitted, except [errorMessage], which is always present. The account fields and
 * [configurationState] are absent when the job has no resolved chess account.
 */
@JsonInclude(JsonInclude.Include.NON_NULL)
data class JobStatusResponse(
    val jobId: UUID,
    val status: String,
    val gamesImported: Int,
    val gamesSkipped: Int,
    val gamesProcessed: Int,
    /**
     * Games Chess.com returned for the chosen time controls and period, whether newly imported or already stored.
     * Lets a client tell "nothing in this period" from "nothing new".
     */
    val gamesFound: Int,
    /** Always null: exception text and internal codes are never exposed. A failed job carries [failureReason]. */
    @field:JsonInclude(JsonInclude.Include.ALWAYS)
    val errorMessage: String? = null,
    /** Why the job failed; absent unless it failed. */
    val failureReason: ImportFailureReason? = null,
    val analysisStatus: String,
    val accountId: UUID? = null,
    val platform: String? = null,
    val username: String? = null,
    val fromDate: String? = null,
    val toDate: String? = null,
    val timeControls: List<String>? = null,
    val playerColor: String? = null,
    val multiPv: Int? = null,
    val configurationState: String? = null,
    /**
     * Derived position/occurrence processing status for the archives this job
     * requested, or absent when the request covers no durable archive unit yet
     * (for example a current-month-only import, whose derived outcome is carried
     * by `status`). See `GameImportController.derivedStatusFor`.
     */
    val derivedStatus: String? = null,
    /**
     * The optional per-import eligible-game cap and how much of it this job has
     * spent so far. Both are omitted when the job has no cap, so that jobs
     * created before/without this feature keep their exact existing response
     * shape.
     */
    val maxEligibleGames: Int? = null,
    val eligibleGamesSelected: Int? = null,
)
