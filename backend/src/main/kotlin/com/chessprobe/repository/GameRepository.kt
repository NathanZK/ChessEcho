package com.chessprobe.repository

import com.chessprobe.domain.Game
import org.springframework.data.domain.Page
import org.springframework.data.domain.Pageable
import org.springframework.data.jpa.repository.JpaRepository
import org.springframework.data.jpa.repository.Modifying
import org.springframework.data.jpa.repository.Query
import org.springframework.data.repository.query.Param
import org.springframework.transaction.annotation.Transactional
import java.util.UUID

/**
 * The positions of account `:chessAccountId` that are eligible for engine analysis and have none (#897, #887): some
 * account reached them with one colour at least `:minOccurrences` times. May repeat a position.
 */
const val PENDING_POSITION_IDS = """
    SELECT q.position_id FROM position_occurrence q
    WHERE q.position_id IN (
        SELECT u.position_id FROM position_occurrence u
        WHERE u.chess_account_id = :chessAccountId
          AND NOT EXISTS (SELECT 1 FROM engine_analysis ea WHERE ea.position_id = u.position_id)
    )
    GROUP BY q.position_id, q.chess_account_id, q.player_color
    HAVING COUNT(*) >= :minOccurrences
"""

/**
 * SQL behind [GameRepository.findAnalyzedGameIds], shared with the statement that records them on a snapshot. The
 * games still waiting for analysis are computed once and anti-joined, so the cost does not multiply per game.
 */
const val ANALYZED_GAME_IDS = """
    SELECT g.id FROM game g
    LEFT JOIN (
        SELECT DISTINCT po.game_id FROM position_occurrence po
        WHERE po.chess_account_id = :chessAccountId
          AND po.position_id IN ($PENDING_POSITION_IDS)
    ) pending ON pending.game_id = g.id
    WHERE g.chess_account_id = :chessAccountId
      AND pending.game_id IS NULL
      AND EXISTS (SELECT 1 FROM position_occurrence o WHERE o.game_id = g.id)
"""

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

    /** Whether account [chessAccountId] has imported any game. */
    fun existsByChessAccountId(chessAccountId: UUID): Boolean

    /** Distinct positions of account [chessAccountId] still to be analysed; see [PENDING_POSITION_IDS]. */
    @Query(value = "SELECT DISTINCT p.position_id FROM (" + PENDING_POSITION_IDS + ") p", nativeQuery = true)
    fun findPendingPositionIds(
        @Param("chessAccountId") chessAccountId: UUID,
        @Param("minOccurrences") minOccurrences: Long,
    ): List<UUID>

    /** How many of account [chessAccountId]'s games hold at least one position still to be analysed. */
    @Query(
        value =
            "SELECT COUNT(DISTINCT po.game_id) FROM position_occurrence po " +
                "WHERE po.chess_account_id = :chessAccountId AND po.position_id IN (" + PENDING_POSITION_IDS + ")",
        nativeQuery = true,
    )
    fun countGamesWithPendingPositions(
        @Param("chessAccountId") chessAccountId: UUID,
        @Param("minOccurrences") minOccurrences: Long,
    ): Long

    /**
     * `1` when any position of account [chessAccountId] that meets the threshold already has an engine analysis,
     * otherwise `0`. A number, not a boolean: PostgreSQL returns `EXISTS` as a boolean and SQLite as an integer.
     */
    @Query(
        value =
            "SELECT CASE WHEN EXISTS (SELECT 1 FROM position_occurrence q WHERE q.position_id IN (" +
                "SELECT u.position_id FROM position_occurrence u JOIN engine_analysis ea ON ea.position_id = u.position_id " +
                "WHERE u.chess_account_id = :chessAccountId) " +
                "GROUP BY q.position_id, q.chess_account_id, q.player_color HAVING COUNT(*) >= :minOccurrences) " +
                "THEN 1 ELSE 0 END",
        nativeQuery = true,
    )
    fun analysedEligiblePositionFlag(
        @Param("chessAccountId") chessAccountId: UUID,
        @Param("minOccurrences") minOccurrences: Long,
    ): Int

    /** Records that analysis of game [id] was requested; keeps the first time. Runs in its own transaction. */
    @Transactional
    @Modifying
    @Query(value = "UPDATE game SET analysis_requested_at = COALESCE(analysis_requested_at, now()) WHERE id = :id", nativeQuery = true)
    fun markAnalysisRequested(
        @Param("id") id: UUID,
    )

    /** Games imported from the archive with id [id], oldest played first. */
    fun findAllByImportedArchiveIdOrderByPlayedAtAsc(id: UUID): List<Game>

    /**
     * Account [chessAccountId]'s analysed games: those with at least one occurrence whose every qualifying position has
     * an engine analysis. A position qualifies as it does for the engine: some account reached it with one colour at
     * least [minOccurrences] times. That is counted from the occurrences themselves, because import writes
     * `user_position_stats` afterwards and a game must not read as analysed in between.
     */
    @Query(value = ANALYZED_GAME_IDS, nativeQuery = true)
    fun findAnalyzedGameIds(
        @Param("chessAccountId") chessAccountId: UUID,
        @Param("minOccurrences") minOccurrences: Long,
    ): List<UUID>

    /**
     * The games holding account [chessAccountId]'s occurrences of any position clustered in [snapshotIds], each once.
     * Loading them first keeps a game's PGN from being repeated on every occurrence row.
     */
    @Query(
        "SELECT g FROM Game g WHERE g.id IN (SELECT po.game.id FROM PositionOccurrence po " +
            "WHERE po.chessAccount.id = :chessAccountId AND po.position.id IN " +
            "(SELECT a.id.positionId FROM PositionClusterAssignment a " +
            "WHERE a.id.snapshotId IN :snapshotIds AND a.clusterId IS NOT NULL))",
    )
    fun findClusteredGames(
        @Param("chessAccountId") chessAccountId: UUID,
        @Param("snapshotIds") snapshotIds: Collection<UUID>,
    ): List<Game>
}
