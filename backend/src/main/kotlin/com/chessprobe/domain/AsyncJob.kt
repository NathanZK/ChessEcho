package com.chessprobe.domain

import jakarta.persistence.AttributeConverter
import jakarta.persistence.Column
import jakarta.persistence.Convert
import jakarta.persistence.Converter
import jakarta.persistence.Entity
import jakarta.persistence.EnumType
import jakarta.persistence.Enumerated
import jakarta.persistence.FetchType
import jakarta.persistence.GeneratedValue
import jakarta.persistence.GenerationType
import jakarta.persistence.Id
import jakarta.persistence.JoinColumn
import jakarta.persistence.ManyToOne
import jakarta.persistence.PostLoad
import jakarta.persistence.PostPersist
import jakarta.persistence.PrePersist
import jakarta.persistence.PreUpdate
import jakarta.persistence.Table
import jakarta.persistence.Transient
import java.time.Instant
import java.time.YearMonth
import java.util.UUID

/**
 * A queued import is a durable command, not a projection of a later request.
 * Account and import options are captured once and are never replaced by the
 * caller while the worker is running.
 */
@Entity
@Table(name = "async_job")
class AsyncJob(
    @Id
    @GeneratedValue(strategy = GenerationType.UUID)
    val id: UUID = UUID.randomUUID(),
    @ManyToOne(fetch = FetchType.LAZY)
    @JoinColumn(name = "app_user_id")
    val appUser: AppUser? = null,
    @ManyToOne(fetch = FetchType.LAZY)
    @JoinColumn(name = "chess_account_id")
    val chessAccount: ChessAccount? = null,
    @Column(nullable = false)
    val username: String,
    @Column(nullable = false)
    val platform: String,
    @Column(nullable = false)
    var status: String = "QUEUED",
    @Column(name = "games_imported", nullable = false)
    var gamesImported: Int = 0,
    @Column(name = "games_skipped", nullable = false)
    var gamesSkipped: Int = 0,
    @Column(name = "games_processed", nullable = false)
    var gamesProcessed: Int = 0,
    @Column(name = "analysis_status", nullable = false)
    var analysisStatus: String = "NOT_STARTED",
    @Column(name = "games_found", nullable = false)
    var gamesFound: Int = 0,
    @Enumerated(EnumType.STRING)
    @Column(name = "failure_reason")
    var failureReason: ImportFailureReason? = null,
    @Convert(converter = FailedPositionIdsConverter::class)
    @Column(name = "failed_position_ids", columnDefinition = "TEXT")
    var failedPositionIds: Set<UUID> = emptySet(),
    @Column(name = "from_date")
    var fromDate: String? = null,
    @Column(name = "to_date")
    var toDate: String? = null,
    @Column(name = "time_controls_csv")
    var timeControlsCsv: String? = null,
    @Column(name = "player_color")
    var playerColor: String? = null,
    @Column(name = "analysis_multi_pv")
    val analysisMultiPv: Int? = null,
    @Column(name = "max_eligible_games")
    val maxEligibleGames: Int? = null,
    @Column(name = "eligible_games_selected", nullable = false)
    var eligibleGamesSelected: Int = 0,
    @Column(name = "configuration_state", nullable = false)
    var configurationState: String = CONFIGURATION_UNRESOLVED,
    @Column(name = "worker_token")
    var workerToken: UUID? = null,
    @Column(name = "lease_expires_at")
    var leaseExpiresAt: Instant? = null,
    @Column(name = "started_at")
    var startedAt: Instant? = null,
    @Column(name = "created_at", nullable = false)
    val createdAt: Instant = Instant.now(),
    @Column(name = "updated_at", nullable = false)
    var updatedAt: Instant = Instant.now(),
) {
    @Transient
    private var persistedConfiguration: ConfigurationSnapshot? = null

    /**
     * JPA insert hook: validates the configuration (throws [IllegalArgumentException] on an invalid one)
     * and snapshots it as the baseline that later updates must not change.
     */
    @PrePersist
    fun validateBeforeInsert() {
        validateConfiguration()
        persistedConfiguration = currentConfiguration()
    }

    /**
     * Stores [failedPositionIds] as a comma-separated UUID list in a `TEXT` column; a `null` or blank
     * column reads as an empty set.
     */
    @Converter
    class FailedPositionIdsConverter : AttributeConverter<Set<UUID>, String> {
        override fun convertToDatabaseColumn(attribute: Set<UUID>?): String = attribute.orEmpty().joinToString(",") { it.toString() }

        override fun convertToEntityAttribute(dbData: String?): Set<UUID> =
            dbData
                ?.split(',')
                ?.filter { it.isNotBlank() }
                ?.map(UUID::fromString)
                ?.toSet()
                ?: emptySet()
    }

    /**
     * JPA update hook: throws [IllegalStateException] if any captured import option changed since the row was loaded or
     * inserted, then revalidates.
     *
     * Validation is skipped for a row already marked `FAILED` with [ImportFailureReason.INTERNAL], so a
     * malformed job can still be failed and saved.
     */
    @PreUpdate
    fun validateBeforeUpdate() {
        val previous = persistedConfiguration
        if (previous != null && previous != currentConfiguration()) {
            throw IllegalStateException("Async job configuration is immutable after insertion")
        }
        if (!(status == "FAILED" && failureReason == ImportFailureReason.INTERNAL)) {
            validateConfiguration()
        }
        persistedConfiguration = currentConfiguration()
    }

    /** JPA load/insert hook that records the current configuration as the immutability baseline checked on update. */
    @PostLoad
    @PostPersist
    fun capturePersistedConfiguration() {
        persistedConfiguration = currentConfiguration()
    }

    /**
     * READY is the only state a worker may execute. UNRESOLVED is retained as a
     * fail-closed state for malformed/legacy rows and cannot authorize reads.
     */
    fun validateConfiguration() {
        require(configurationState == CONFIGURATION_READY || configurationState == CONFIGURATION_UNRESOLVED) {
            "configurationState must be READY or UNRESOLVED"
        }
        require(status in ALLOWED_STATUSES) { "status must be one of $ALLOWED_STATUSES" }
        require(platform == Platform.CHESS_COM.name) { "platform must be CHESS_COM" }
        validateDate(fromDate, "fromDate")
        validateDate(toDate, "toDate")
        if (fromDate != null && toDate != null) {
            require(fromDate!! <= toDate!!) { "fromDate must not be after toDate" }
        }
        require(analysisMultiPv == null || analysisMultiPv > 0) {
            "analysisMultiPv must be positive"
        }
        require(maxEligibleGames == null || maxEligibleGames > 0) {
            "maxEligibleGames must be positive"
        }
        if (configurationState == CONFIGURATION_READY) {
            require(chessAccount != null) { "READY jobs require a chess account" }
            require(username == username.trim() && username.isNotBlank()) { "READY jobs require a canonical username" }
            require(playerColor in ALLOWED_PLAYER_COLORS) { "READY jobs require a valid player color" }
            require(!timeControlsCsv.isNullOrBlank()) { "READY jobs require time controls" }
            val values = timeControlsCsv!!.split(',')
            require(
                values.distinct().size == values.size &&
                    values == values.sorted() &&
                    values.all { it in ALLOWED_TIME_CONTROLS },
            ) {
                "READY jobs require canonical time controls"
            }
        }
    }

    /** `true` when the job's configuration is `READY`, the only state a worker may execute. */
    fun isReady(): Boolean = configurationState == CONFIGURATION_READY

    /** `true` for a malformed or legacy job whose configuration is `UNRESOLVED`; such a job must fail closed. */
    fun isUnresolved(): Boolean = configurationState == CONFIGURATION_UNRESOLVED

    private fun validateDate(
        value: String?,
        field: String,
    ) {
        if (value == null) return
        require(value.matches(DATE_PATTERN)) { "$field must be in YYYY-MM format" }
        YearMonth.parse(value)
    }

    private fun currentConfiguration(): ConfigurationSnapshot =
        ConfigurationSnapshot(
            appUserId = appUser?.id,
            chessAccountId = chessAccount?.id,
            username = username,
            platform = platform,
            fromDate = fromDate,
            toDate = toDate,
            timeControlsCsv = timeControlsCsv,
            playerColor = playerColor,
            analysisMultiPv = analysisMultiPv,
            maxEligibleGames = maxEligibleGames,
            configurationState = configurationState,
        )

    private data class ConfigurationSnapshot(
        val appUserId: UUID?,
        val chessAccountId: UUID?,
        val username: String,
        val platform: String,
        val fromDate: String?,
        val toDate: String?,
        val timeControlsCsv: String?,
        val playerColor: String?,
        val analysisMultiPv: Int?,
        val maxEligibleGames: Int?,
        val configurationState: String,
    )

    /**
     * Allowed values enforced by [validateConfiguration].
     *
     * The configuration states and job statuses apply to every job; the player colors and canonical (sorted, distinct)
     * time controls are only required of READY jobs. Date bounds must be `YYYY-MM`.
     */
    companion object {
        const val CONFIGURATION_READY = "READY"
        const val CONFIGURATION_UNRESOLVED = "UNRESOLVED"
        val ALLOWED_STATUSES = setOf("QUEUED", "PROCESSING", "COMPLETED", "FAILED")
        val ALLOWED_PLAYER_COLORS = setOf("WHITE", "BLACK", "BOTH")
        val ALLOWED_TIME_CONTROLS = setOf("BLITZ", "RAPID", "BULLET", "CLASSICAL")
        private val DATE_PATTERN = Regex("\\d{4}-(0[1-9]|1[0-2])")
    }
}
