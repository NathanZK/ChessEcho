package com.chessprobe.dto

import com.chessprobe.domain.Platform
import com.chessprobe.domain.PlayerColor
import com.chessprobe.domain.TimeControl
import jakarta.validation.constraints.AssertTrue
import jakarta.validation.constraints.NotEmpty
import jakarta.validation.constraints.NotNull
import jakarta.validation.constraints.Pattern
import jakarta.validation.constraints.Positive
import java.time.YearMonth
import java.util.UUID

/**
 * The import request deliberately supports two disjoint selector forms:
 *
 *  * an authenticated request selects an already-associated account by UUID;
 *  * a guest request selects an unclaimed account by the normalized provider
 *    platform and username pair.
 *
 * Platform and username are nullable because they are optional snapshots in the
 * account form. They are validated as a pair only when [accountId] is absent.
 */
data class ImportGamesRequest(
    val accountId: UUID? = null,
    val platform: Platform? = null,
    val username: String = "",
    @field:NotEmpty(message = "at least one timeControl is required")
    val timeControls: List<TimeControl> = emptyList(),
    @field:NotNull(message = "playerColor must not be null")
    val playerColor: PlayerColor? = PlayerColor.BOTH,
    @field:Pattern(
        regexp = "\\d{4}-(0[1-9]|1[0-2])",
        message = "fromDate must be in YYYY-MM format",
    )
    val fromDate: String? = null,
    @field:Pattern(
        regexp = "\\d{4}-(0[1-9]|1[0-2])",
        message = "toDate must be in YYYY-MM format",
    )
    val toDate: String? = null,
    @field:Positive(message = "multiPv must be positive")
    val multiPv: Int? = null,
    @field:Positive(message = "maxEligibleGames must be positive")
    val maxEligibleGames: Int? = null,
) {
    /**
     * Bean validation runs before the controller can inspect the request. This
     * check enforces selector cardinality without treating optional account
     * snapshots as a second selector.
     */
    @AssertTrue(message = "an accountId or both platform and username are required")
    fun hasSelector(): Boolean =
        if (accountId != null) {
            true
        } else {
            platform != null && !username.isNullOrBlank()
        }

    /**
     * Bean-validation check that [fromDate] is not after [toDate]; passes when either is absent and fails when a date
     * cannot be parsed.
     */
    @AssertTrue(message = "fromDate must not be after toDate")
    fun hasOrderedDateRange(): Boolean {
        if (fromDate == null || toDate == null) return true
        return runCatching { YearMonth.parse(fromDate) <= YearMonth.parse(toDate) }.getOrDefault(false)
    }

    /** Trimmed [username], or `null` when it is blank. */
    fun normalizedUsername(): String? = username.trim().takeIf { it.isNotEmpty() }

    /** The selected platform's name, or `null` when none was given. */
    fun normalizedPlatform(): String? = platform?.name?.trim()?.uppercase()

    /**
     * [timeControls] de-duplicated, sorted by name and comma-joined (for example `BLITZ,BULLET,RAPID`), the form
     * stored on the import job; empty when none are selected.
     */
    fun canonicalTimeControls(): String =
        timeControls
            .distinct()
            .sortedBy { it.name }
            .joinToString(",") { it.name }

    /** Trimmed [fromDate] (`YYYY-MM`), or `null` when absent. */
    fun normalizedFromDate(): String? = fromDate?.trim()

    /** Trimmed [toDate] (`YYYY-MM`), or `null` when absent. */
    fun normalizedToDate(): String? = toDate?.trim()

    /** `true` when the request selects an associated account by [accountId] rather than by platform and username. */
    fun isAuthenticatedForm(): Boolean = accountId != null
}
