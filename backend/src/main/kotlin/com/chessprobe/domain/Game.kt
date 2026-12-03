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
import org.hibernate.annotations.OnDelete
import org.hibernate.annotations.OnDeleteAction
import java.time.Instant
import java.util.UUID

/**
 * A game imported from a platform for a [ChessAccount] (`game` table), keyed on the platform by [platformGameId].
 *
 * [importedArchive] is set to `null` in the database when its archive row is deleted. [timeControl] and [result] are
 * the platform's raw values.
 */
@Entity
@Table(name = "game")
class Game(
    @Id
    @GeneratedValue(strategy = GenerationType.UUID)
    val id: UUID = UUID.randomUUID(),
    @ManyToOne(fetch = FetchType.LAZY)
    @JoinColumn(name = "chess_account_id", nullable = false)
    val chessAccount: ChessAccount,
    @ManyToOne(fetch = FetchType.LAZY)
    @JoinColumn(name = "imported_archive_id")
    @OnDelete(action = OnDeleteAction.SET_NULL)
    var importedArchive: ImportedArchive? = null,
    @Column(name = "platform_game_id", nullable = false)
    val platformGameId: String,
    @Column(nullable = false, columnDefinition = "TEXT")
    val pgn: String,
    @Column(name = "time_control")
    val timeControl: String? = null,
    @Column(name = "played_at")
    val playedAt: Instant? = null,
    val result: String? = null,
    /** Outcome from White's side, set at import; null when it cannot be determined. */
    @Enumerated(EnumType.STRING)
    @Column(name = "white_outcome", length = 4)
    var whiteOutcome: PracticalOutcome? = null,
    @Column(name = "white_username")
    val whiteUsername: String? = null,
    @Column(name = "black_username")
    val blackUsername: String? = null,
    @Column(name = "created_at")
    val createdAt: Instant = Instant.now(),
    /** When analysis of this game was first requested; written only by `GameRepository.markAnalysisRequested`. */
    @Column(name = "analysis_requested_at", updatable = false)
    val analysisRequestedAt: Instant? = null,
)
