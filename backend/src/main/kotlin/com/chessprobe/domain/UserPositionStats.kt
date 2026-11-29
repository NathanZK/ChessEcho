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
import jakarta.persistence.UniqueConstraint
import java.time.Instant
import java.util.UUID

/**
 * How often a [ChessAccount] reached a [Position] as one color (`user_position_stats` table, unique per account,
 * position and color).
 *
 * Recomputed from position occurrences by `UserPositionStatsBatchService` after imports.
 */
@Entity
@Table(
    name = "user_position_stats",
    uniqueConstraints = [
        UniqueConstraint(
            columnNames = ["chess_account_id", "position_id", "player_color"],
        ),
    ],
)
class UserPositionStats(
    @Id
    @GeneratedValue(strategy = GenerationType.UUID)
    val id: UUID = UUID.randomUUID(),
    @ManyToOne(fetch = FetchType.LAZY)
    @JoinColumn(name = "chess_account_id", nullable = false)
    val chessAccount: ChessAccount,
    @ManyToOne(fetch = FetchType.LAZY)
    @JoinColumn(name = "position_id", nullable = false)
    val position: Position,
    @Column(nullable = false)
    val playerColor: String,
    @Column(name = "times_reached", nullable = false)
    var timesReached: Int = 0,
    @Column(name = "updated_at", nullable = false)
    var updatedAt: Instant = Instant.now(),
)
