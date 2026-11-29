package com.chessprobe.repository

import com.chessprobe.domain.Game
import org.springframework.data.domain.Page
import org.springframework.data.domain.Pageable
import org.springframework.data.jpa.repository.JpaRepository
import org.springframework.data.jpa.repository.Query
import java.util.UUID

/**
 * Persistence for imported [Game]s, scoped by chess account; used to skip games already imported and to list
 * games by play date.
 */
interface GameRepository : JpaRepository<Game, UUID> {
    /** Whether game [platformGameId] (the platform's own id) is already imported for [chessAccount]. */
    fun existsByChessAccountAndPlatformGameId(
        chessAccount: com.chessprobe.domain.ChessAccount,
        platformGameId: String,
    ): Boolean

    /** The subset of [platformGameIds] already imported for [chessAccount], in no defined order. */
    @Query("SELECT g.platformGameId FROM Game g WHERE g.chessAccount = :chessAccount AND g.platformGameId IN :platformGameIds")
    fun findPlatformGameIdsByChessAccountAndPlatformGameIdIn(
        chessAccount: com.chessprobe.domain.ChessAccount,
        platformGameIds: List<String>,
    ): List<String>

    /** One [pageable] page of [chessAccount]'s games, most recently played first. */
    fun findAllByChessAccountOrderByPlayedAtDesc(
        chessAccount: com.chessprobe.domain.ChessAccount,
        pageable: Pageable,
    ): Page<Game>

    /** All of [chessAccount]'s games, most recently played first, unpaged. */
    fun findAllByChessAccountOrderByPlayedAtDesc(chessAccount: com.chessprobe.domain.ChessAccount): List<Game>

    /** Games imported from the archive with id [id], oldest played first. */
    fun findAllByImportedArchiveIdOrderByPlayedAtAsc(id: UUID): List<Game>
}
