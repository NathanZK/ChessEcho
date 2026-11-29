package com.chessprobe.domain

import jakarta.persistence.Column
import jakarta.persistence.Entity
import jakarta.persistence.GeneratedValue
import jakarta.persistence.GenerationType
import jakarta.persistence.Id
import jakarta.persistence.Table
import java.time.Instant
import java.util.UUID

/**
 * A unique board position shared across games and accounts (`position` table).
 *
 * [hash] is the deduplication key derived from the first four FEN fields (placement, side to move, castling,
 * en passant), so positions differing only in move counters share one row.
 */
@Entity
@Table(name = "position")
class Position(
    @Id
    @GeneratedValue(strategy = GenerationType.UUID)
    val id: UUID = UUID.randomUUID(),
    @Column(nullable = false, unique = true)
    val hash: String,
    @Column(nullable = false)
    val fen: String,
    @Column(name = "created_at", nullable = false)
    val createdAt: Instant = Instant.now(),
)
