package com.chessprobe.domain

import jakarta.persistence.Column
import jakarta.persistence.Entity
import jakarta.persistence.FetchType
import jakarta.persistence.GeneratedValue
import jakarta.persistence.GenerationType
import jakarta.persistence.Id
import jakarta.persistence.JoinColumn
import jakarta.persistence.ManyToOne
import jakarta.persistence.Table
import org.hibernate.annotations.JdbcTypeCode
import org.hibernate.type.SqlTypes
import java.time.Instant
import java.util.UUID

/**
 * A monthly game archive already fetched for a [ChessAccount] (`imported_archive` table).
 *
 * [yearMonth] is the archive month as `YYYY-MM`. [filterCounts] says which filters the month was fetched for: a
 * [filterKey] that is present means that time control and side were fetched, and its value is how many games
 * Chess.com returned for them. A later import skips the download only when all of its keys are present.
 */
@Entity
@Table(name = "imported_archive")
class ImportedArchive(
    @Id
    @GeneratedValue(strategy = GenerationType.UUID)
    val id: UUID = UUID.randomUUID(),
    @ManyToOne(fetch = FetchType.LAZY)
    @JoinColumn(name = "chess_account_id", nullable = false)
    val chessAccount: ChessAccount,
    @Column(name = "archive_url", nullable = false)
    val archiveUrl: String,
    @Column(name = "year_month", nullable = false)
    val yearMonth: String,
    @JdbcTypeCode(SqlTypes.JSON)
    @Column(name = "filter_counts", nullable = false)
    var filterCounts: Map<String, Int> = emptyMap(),
    @Column(name = "imported_at", nullable = false)
    val importedAt: Instant = Instant.now(),
) {
    /** The games matching these filters, or `null` when the month was never fetched for one of them. */
    fun matchingGames(
        timeControls: List<TimeControl>,
        playerColor: PlayerColor,
    ): Int? = filterKeys(timeControls, playerColor).map { filterCounts[it] ?: return null }.sum()

    /** The [filterCounts] keys. */
    companion object {
        /** The key for one time control and one side; [side] is `WHITE` or `BLACK`, never `BOTH`. */
        fun filterKey(
            timeControl: TimeControl,
            side: PlayerColor,
        ): String = "$timeControl:$side"

        /** Every key an import with these filters covers; [PlayerColor.BOTH] covers both sides. */
        fun filterKeys(
            timeControls: List<TimeControl>,
            playerColor: PlayerColor,
        ): List<String> {
            val sides =
                if (playerColor == PlayerColor.BOTH) listOf(PlayerColor.WHITE, PlayerColor.BLACK) else listOf(playerColor)
            return timeControls.distinct().flatMap { timeControl -> sides.map { filterKey(timeControl, it) } }
        }
    }
}
