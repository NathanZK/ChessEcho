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
 * A username on an external chess platform (`chess_account` table); games, imports and statistics are scoped to it.
 *
 * [platform] holds a [Platform] name.
 */
@Entity
@Table(name = "chess_account")
class ChessAccount(
    @Id
    @GeneratedValue(strategy = GenerationType.UUID)
    val id: UUID = UUID.randomUUID(),
    @Column(nullable = false)
    val platform: String,
    @Column(nullable = false)
    val username: String,
    @Column(name = "created_at")
    val createdAt: Instant = Instant.now(),
)
