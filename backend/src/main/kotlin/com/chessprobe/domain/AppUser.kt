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
 * Application user (`app_user` table) that owns sessions, credentials and account connections.
 *
 * [email] is unique when present.
 */
@Entity
@Table(name = "app_user")
class AppUser(
    @Id
    @GeneratedValue(strategy = GenerationType.UUID)
    val id: UUID = UUID.randomUUID(),
    @Column(nullable = true, unique = true)
    val email: String? = null,
    @Column(name = "created_at")
    val createdAt: Instant = Instant.now(),
)
