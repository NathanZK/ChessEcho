package com.chessprobe.domain

import jakarta.persistence.AttributeConverter
import jakarta.persistence.Column
import jakarta.persistence.Convert
import jakarta.persistence.Converter
import jakarta.persistence.Entity
import jakarta.persistence.EnumType
import jakarta.persistence.Enumerated
import jakarta.persistence.Id
import jakarta.persistence.Table
import java.util.UUID

/** How the last account-wide analysis stands in the database. A running or waiting job also lives in memory. */
enum class AnalysisRunState {
    /** Started and not finished; with no job in memory it stopped (restart or crash). */
    RUNNING,

    /** Ended with queued positions still unanalysed because the engine failed or skipped them. */
    STOPPED,

    /** Ended with queued positions still unanalysed because no engine capacity came free. */
    PARTLY_ANALYSED,

    /** Every queued position was analysed. */
    COMPLETED,
}

/**
 * Per-account analysis record (`account_analysis` table). [runState] is `null` until the first account-wide analysis;
 * [queuedPositionIds] are the positions that run set out to analyse and [runByGuest] whether a guest started it;
 * [guestTokenHash] is the SHA-256 of the one guest token that may currently read the account's analyses.
 */
@Entity
@Table(name = "account_analysis")
class AccountAnalysis(
    @Id
    @Column(name = "chess_account_id")
    val chessAccountId: UUID,
    @Enumerated(EnumType.STRING)
    @Column(name = "run_state", length = 20)
    var runState: AnalysisRunState? = null,
    @Convert(converter = UuidSetConverter::class)
    @Column(name = "queued_position_ids", columnDefinition = "TEXT")
    var queuedPositionIds: Set<UUID> = emptySet(),
    @Column(name = "run_by_guest", nullable = false)
    var runByGuest: Boolean = false,
    @Column(name = "guest_token_hash", length = 64)
    var guestTokenHash: String? = null,
)

/** Stores a set of ids as a comma-separated list in a `TEXT` column; a `null` or blank column reads as an empty set. */
@Converter
class UuidSetConverter : AttributeConverter<Set<UUID>, String> {
    override fun convertToDatabaseColumn(attribute: Set<UUID>?): String = attribute.orEmpty().joinToString(",") { it.toString() }

    override fun convertToEntityAttribute(dbData: String?): Set<UUID> =
        dbData
            ?.split(',')
            ?.filter { it.isNotBlank() }
            ?.map(UUID::fromString)
            ?.toSet()
            ?: emptySet()
}
