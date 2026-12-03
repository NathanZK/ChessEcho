package com.chessprobe.domain

import jakarta.persistence.Column
import jakarta.persistence.Entity
import jakarta.persistence.EnumType
import jakarta.persistence.Enumerated
import jakarta.persistence.FetchType
import jakarta.persistence.GeneratedValue
import jakarta.persistence.GenerationType
import jakarta.persistence.Id
import jakarta.persistence.JoinColumn
import jakarta.persistence.ManyToOne
import jakarta.persistence.Table
import java.time.Instant
import java.util.UUID

/** Timer of a training attempt: an open-ended `STOPWATCH`, a `COUNTDOWN` with a time allowance, or `OFF` for none. */
enum class TrainingAttemptMode {
    STOPWATCH,
    COUNTDOWN,
    OFF,
}

/** How a training attempt ended: a move was `SUBMITTED`, the countdown `EXPIRED`, or the user `CANCELLED`. */
enum class TrainingAttemptOutcome {
    SUBMITTED,
    EXPIRED,
    CANCELLED,
}

/**
 * An attempt at a training position (`training_attempt` table), the one record solved and failed counts come from.
 *
 * [positionHash] is `GameParserService.generateHash` of the position, which need not have a `position` row. The
 * account and user links are `null` for anonymous attempts. [elapsedMs] is the non-negative time spent (`null`
 * without a timer) and [allowedMs] the time allowance (`null` when the attempt had no limit), both in milliseconds.
 */
@Entity
@Table(name = "training_attempt")
class TrainingAttempt(
    @Id
    @GeneratedValue(strategy = GenerationType.UUID)
    val id: UUID = UUID.randomUUID(),
    @Column(nullable = false)
    val puzzleId: String,
    @Column(nullable = false)
    val positionHash: String,
    @Column(nullable = false)
    val playerColor: String,
    @Column(nullable = false)
    val solved: Boolean,
    @Column(nullable = false)
    val hintUsed: Boolean = false,
    @Column(nullable = false)
    @Enumerated(EnumType.STRING)
    val mode: TrainingAttemptMode,
    @Column(nullable = true)
    val elapsedMs: Long? = null,
    @Column(nullable = true)
    val allowedMs: Long? = null,
    @Column(nullable = false)
    @Enumerated(EnumType.STRING)
    val outcome: TrainingAttemptOutcome,
    @ManyToOne(fetch = FetchType.LAZY, optional = true)
    @JoinColumn(name = "chess_account_id", nullable = true)
    val chessAccount: ChessAccount? = null,
    @ManyToOne(fetch = FetchType.LAZY, optional = true)
    @JoinColumn(name = "app_user_id", nullable = true)
    val appUser: AppUser? = null,
    @Column(nullable = false)
    val createdAt: Instant = Instant.now(),
)
