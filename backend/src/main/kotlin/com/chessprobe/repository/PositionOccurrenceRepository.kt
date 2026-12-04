package com.chessprobe.repository

import com.chessprobe.domain.PositionOccurrence
import com.chessprobe.domain.SpeedThresholds
import org.springframework.data.domain.Page
import org.springframework.data.domain.Pageable
import org.springframework.data.jpa.repository.JpaRepository
import org.springframework.data.jpa.repository.Modifying
import org.springframework.data.jpa.repository.Query
import org.springframework.data.repository.query.Param
import java.time.Instant
import java.util.UUID

// JPQL fragments for long decisions: each game judged by its speed's thresholds, ranked by DecisionSeverity ordinal.
private const val SEVERITY_RANK = """
    CASE UPPER(g.timeControl)
      WHEN 'BULLET' THEN
        CASE WHEN po.decisionTimeMs >= :#{#thresholds.bullet.criticalMs} THEN 3
          WHEN po.decisionTimeMs >= :#{#thresholds.bullet.significantMs} THEN 2
          WHEN po.decisionTimeMs >= :#{#thresholds.bullet.minorMs} THEN 1 ELSE 0 END
      WHEN 'BLITZ' THEN
        CASE WHEN po.decisionTimeMs >= :#{#thresholds.blitz.criticalMs} THEN 3
          WHEN po.decisionTimeMs >= :#{#thresholds.blitz.significantMs} THEN 2
          WHEN po.decisionTimeMs >= :#{#thresholds.blitz.minorMs} THEN 1 ELSE 0 END
      WHEN 'RAPID' THEN
        CASE WHEN po.decisionTimeMs >= :#{#thresholds.rapid.criticalMs} THEN 3
          WHEN po.decisionTimeMs >= :#{#thresholds.rapid.significantMs} THEN 2
          WHEN po.decisionTimeMs >= :#{#thresholds.rapid.minorMs} THEN 1 ELSE 0 END
      ELSE
        CASE WHEN po.decisionTimeMs >= :#{#thresholds.classical.criticalMs} THEN 3
          WHEN po.decisionTimeMs >= :#{#thresholds.classical.significantMs} THEN 2
          WHEN po.decisionTimeMs >= :#{#thresholds.classical.minorMs} THEN 1 ELSE 0 END
    END
"""

private const val CRITICAL_MS = """
    CASE UPPER(g.timeControl)
      WHEN 'BULLET' THEN :#{#thresholds.bullet.criticalMs}
      WHEN 'BLITZ' THEN :#{#thresholds.blitz.criticalMs}
      WHEN 'RAPID' THEN :#{#thresholds.rapid.criticalMs}
      ELSE :#{#thresholds.classical.criticalMs}
    END
"""

private const val LONG_DECISION_FILTER = """
    po.chessAccount.id = :chessAccountId
    AND UPPER(g.timeControl) IN :timeControls
    AND po.decisionTimeMs >= :minDurationMs
    AND $SEVERITY_RANK >= :minRank
"""

/**
 * Persistence and aggregate queries over [PositionOccurrence]s (a user's move from a position in one game).
 *
 * Stored colors are `WHITE` or `BLACK`. Queries whose name ends in `OrBoth` (and [findWeaknessAggregations]) treat a
 * `playerColor` of `BOTH` as matching either color; the others match it literally, so `BOTH` finds nothing.
 */
interface PositionOccurrenceRepository : JpaRepository<PositionOccurrence, UUID> {
    /**
     * Inserts an occurrence, or, when one already exists for the same game, position, ply and color, overwrites only
     * its [decisionTimeMs] and [remainingClockMs] (milliseconds; a `null` overwrites a stored value too); the move
     * and other columns of an existing row are left unchanged.
     *
     * PostgreSQL upsert; returns 1 in both cases. Flushes pending changes first and clears the persistence context
     * afterwards, so previously loaded entities are detached.
     */
    @Modifying(clearAutomatically = true, flushAutomatically = true)
    @Query(
        value = """
            INSERT INTO position_occurrence
              (id, game_id, position_id, chess_account_id, ply_number, move_played, player_color, decision_time_ms, remaining_clock_ms, created_at)
            VALUES
              (:id, :gameId, :positionId, :chessAccountId, :plyNumber, :movePlayed, :playerColor, :decisionTimeMs, :remainingClockMs, :createdAt)
            ON CONFLICT (game_id, position_id, ply_number, player_color)
            DO UPDATE SET decision_time_ms = EXCLUDED.decision_time_ms,
                          remaining_clock_ms = EXCLUDED.remaining_clock_ms
        """,
        nativeQuery = true,
    )
    fun insertOrRefreshDecisionTime(
        @Param("id") id: UUID,
        @Param("gameId") gameId: UUID,
        @Param("positionId") positionId: UUID,
        @Param("chessAccountId") chessAccountId: UUID,
        @Param("plyNumber") plyNumber: Int,
        @Param("movePlayed") movePlayed: String,
        @Param("playerColor") playerColor: String,
        @Param("decisionTimeMs") decisionTimeMs: Long?,
        @Param("remainingClockMs") remainingClockMs: Long? = null,
        @Param("createdAt") createdAt: Instant,
    ): Int

    /** Occurrences from any of [gameIds], in no defined order. */
    fun findByGameIdIn(gameIds: Collection<UUID>): List<PositionOccurrence>

    /** Occurrences of game [gameId] in move order (ascending ply). */
    fun findAllByGameIdOrderByPlyNumberAsc(gameId: UUID): List<PositionOccurrence>

    /**
     * One page of account [chessAccountId]'s moves with a decision time of at least [minDurationMs] milliseconds,
     * in games whose upper-cased time control is in [timeControls] (pass upper-case names), and whose severity
     * under that speed's [thresholds] has a `DecisionSeverity` ordinal of at least [minRank] (0 keeps every band). Moves without
     * a recorded decision time are excluded.
     *
     * Sorted by severity (most severe first), then decision time as a share of that speed's Critical threshold
     * (largest first), then id; game, position and account are fetched eagerly. `STANDARD` is judged as Classical.
     */
    @Query(
        value = """
            SELECT po FROM PositionOccurrence po
            JOIN FETCH po.game g
            JOIN FETCH po.position p
            JOIN FETCH po.chessAccount a
            WHERE $LONG_DECISION_FILTER
            ORDER BY $SEVERITY_RANK DESC,
                     CAST(po.decisionTimeMs AS Double) / $CRITICAL_MS DESC,
                     po.id ASC
        """,
        countQuery = """
            SELECT COUNT(po) FROM PositionOccurrence po
            JOIN po.game g
            WHERE $LONG_DECISION_FILTER
        """,
    )
    fun findLongDecisionOccurrences(
        @Param("chessAccountId") chessAccountId: UUID,
        @Param("timeControls") timeControls: Collection<String>,
        @Param("minRank") minRank: Int,
        @Param("minDurationMs") minDurationMs: Long,
        @Param("thresholds") thresholds: SpeedThresholds,
        pageable: Pageable,
    ): Page<PositionOccurrence>

    /**
     * Overwrites the clock fields of the occurrence identified by game, position, ply and color; returns 1, or 0 when
     * no such occurrence exists (nothing is inserted). [decisionTimeMs] and [remainingClockMs] are milliseconds.
     *
     * Bulk JPQL update; flushes pending changes first and clears the persistence context afterwards.
     */
    @Modifying(clearAutomatically = true, flushAutomatically = true)
    @Query(
        """
        UPDATE PositionOccurrence po
        SET po.decisionTimeMs = :decisionTimeMs,
            po.remainingClockMs = :remainingClockMs
        WHERE po.game.id = :gameId
          AND po.position.id = :positionId
          AND po.plyNumber = :plyNumber
          AND po.playerColor = :playerColor
        """,
    )
    fun updateDecisionTime(
        @Param("gameId") gameId: UUID,
        @Param("positionId") positionId: UUID,
        @Param("plyNumber") plyNumber: Int,
        @Param("playerColor") playerColor: String,
        @Param("decisionTimeMs") decisionTimeMs: Long?,
        @Param("remainingClockMs") remainingClockMs: Long? = null,
    ): Int

    /** Occurrences of position [positionId] across all accounts and colors, in no defined order. */
    fun findByPositionId(positionId: UUID): List<PositionOccurrence>

    /**
     * The occurrences with the given [ids], with game, position and account fetched eagerly; unknown ids are simply
     * missing, and the order is undefined.
     */
    @Query(
        """
        SELECT DISTINCT po FROM PositionOccurrence po
        JOIN FETCH po.game
        JOIN FETCH po.position
        JOIN FETCH po.chessAccount
        WHERE po.id IN :ids
        """,
    )
    fun findSelectedWithOperationalFacts(
        @Param("ids") ids: Set<UUID>,
    ): List<PositionOccurrence>

    /**
     * Account [chessAccountId]'s occurrences of one position as [playerColor] (literal match), oldest first by game
     * play date (falling back to the occurrence's creation time), with the game fetched eagerly.
     */
    @Query(
        """
        SELECT po FROM PositionOccurrence po
        JOIN FETCH po.game
        WHERE po.chessAccount.id = :chessAccountId
          AND po.position.id = :positionId
          AND po.playerColor = :playerColor
        ORDER BY COALESCE(po.game.playedAt, po.createdAt) ASC, po.createdAt ASC, po.id ASC
        """,
    )
    fun findProgressOccurrences(
        @Param("chessAccountId") chessAccountId: UUID,
        @Param("positionId") positionId: UUID,
        @Param("playerColor") playerColor: String,
    ): List<PositionOccurrence>

    /**
     * The columns progress needs for account [chessAccountId]'s occurrences of [positionIds], either color, unordered.
     * Loads no entities, so no PGN.
     */
    @Query(
        """
        SELECT new com.chessprobe.repository.ProgressOccurrenceRow(
            po.position.id, po.playerColor, po.movePlayed, po.game.id, po.game.playedAt)
        FROM PositionOccurrence po
        WHERE po.chessAccount.id = :chessAccountId
          AND po.position.id IN :positionIds
        """,
    )
    fun findProgressRows(
        @Param("chessAccountId") chessAccountId: UUID,
        @Param("positionIds") positionIds: Collection<UUID>,
    ): List<ProgressOccurrenceRow>

    /** All of account [chessAccountId]'s occurrences as [playerColor] (literal match), in no defined order. */
    fun findByChessAccountIdAndPlayerColor(
        chessAccountId: UUID,
        playerColor: String,
    ): List<PositionOccurrence>

    /** Account [chessAccountId]'s occurrences of [positionIds] as [playerColor] (literal match), unordered. */
    fun findByChessAccountIdAndPlayerColorAndPositionIdIn(
        chessAccountId: UUID,
        playerColor: String,
        positionIds: Collection<UUID>,
    ): List<PositionOccurrence>

    /**
     * Account [chessAccountId]'s occurrences, in either color, of the position stored under [hash], newest game first;
     * game, position and account are fetched eagerly.
     */
    @Query(
        """
        SELECT po FROM PositionOccurrence po
        JOIN FETCH po.game
        JOIN FETCH po.position
        JOIN FETCH po.chessAccount
        WHERE po.chessAccount.id = :chessAccountId
          AND po.position.hash = :hash
        ORDER BY po.game.playedAt DESC NULLS LAST, po.plyNumber ASC, po.id ASC
        """,
    )
    fun findAllByChessAccountIdAndPositionHash(
        chessAccountId: UUID,
        hash: String,
    ): List<PositionOccurrence>

    /**
     * Account [chessAccountId]'s occurrences of [positionIds] in either color, newest game first (games without a
     * play date last), then by ply and id; game, position and account are fetched eagerly.
     */
    @Query(
        """
        SELECT DISTINCT po FROM PositionOccurrence po
        JOIN FETCH po.game
        JOIN FETCH po.position
        JOIN FETCH po.chessAccount
        WHERE po.chessAccount.id = :chessAccountId
          AND po.position.id IN :positionIds
        ORDER BY po.game.playedAt DESC NULLS LAST, po.plyNumber ASC, po.id ASC
        """,
    )
    fun findAllByChessAccountIdAndPositionIdIn(
        @Param("chessAccountId") chessAccountId: UUID,
        @Param("positionIds") positionIds: Collection<UUID>,
    ): List<PositionOccurrence>

    /** Each position account [chessAccountId] reached at least once, in either color; no duplicates, no order. */
    @Query(
        """
        SELECT DISTINCT p FROM PositionOccurrence po
        JOIN po.position p
        WHERE po.chessAccount.id = :chessAccountId
        """,
    )
    fun findDistinctPositionsByChessAccountId(
        @Param("chessAccountId") chessAccountId: UUID,
    ): List<com.chessprobe.domain.Position>

    /** How many distinct positions account [chessAccountId] reached in either color; 0 for an account with no games. */
    @Query("SELECT COUNT(DISTINCT po.position.id) FROM PositionOccurrence po WHERE po.chessAccount.id = :chessAccountId")
    fun countDistinctPositionsByChessAccountId(
        @Param("chessAccountId") chessAccountId: UUID,
    ): Long

    /**
     * Account [chessAccountId]'s occurrences of [positionIds] as [playerColor], or in either color when it is `BOTH`;
     * game and position are fetched eagerly and the order is undefined.
     */
    @Query(
        """
        SELECT po FROM PositionOccurrence po
        JOIN FETCH po.game
        JOIN FETCH po.position
        WHERE po.chessAccount.id = :chessAccountId
          AND (:playerColor = 'BOTH' OR po.playerColor = :playerColor)
          AND po.position.id IN :positionIds
        """,
    )
    fun findByChessAccountIdAndPlayerColorOrBothAndPositionIdIn(
        @Param("chessAccountId") chessAccountId: UUID,
        @Param("playerColor") playerColor: String,
        @Param("positionIds") positionIds: Collection<UUID>,
    ): List<PositionOccurrence>

    /** Total occurrences recorded for account [chessAccountId], both colors; 0 for an account with no games. */
    @Query("SELECT COUNT(po) FROM PositionOccurrence po WHERE po.chessAccount.id = :chessAccountId")
    fun countByChessAccountId(
        @Param("chessAccountId") chessAccountId: UUID,
    ): Long

    /** Occurrences recorded for account [chessAccountId] as [playerColor], or in either color when it is `BOTH`. */
    @Query(
        """
        SELECT COUNT(po) FROM PositionOccurrence po
        WHERE po.chessAccount.id = :chessAccountId
          AND (:playerColor = 'BOTH' OR po.playerColor = :playerColor)
        """,
    )
    fun countByChessAccountIdAndPlayerColorOrBoth(
        @Param("chessAccountId") chessAccountId: UUID,
        @Param("playerColor") playerColor: String,
    ): Long

    /**
     * Counts occurrence statistics for a given account across a set of position IDs.
     */
    @Query(
        """
        SELECT new com.chessprobe.repository.PositionOccurrenceCount(po.position.id, po.playerColor, COUNT(po.id))
        FROM PositionOccurrence po
        WHERE po.chessAccount.id = :chessAccountId
          AND po.position.id IN :positionIds
        GROUP BY po.position.id, po.playerColor
        """,
    )
    fun countOccurrencesByAccountAndPositions(
        @Param("chessAccountId") chessAccountId: UUID,
        @Param("positionIds") positionIds: Set<UUID>,
    ): List<PositionOccurrenceCount>

    /**
     * Finds distinct SAN moves played historically from a specific position ID.
     */
    @Query("SELECT DISTINCT po.movePlayed FROM PositionOccurrence po WHERE po.position.id = :positionId")
    fun findDistinctMovesByPositionId(
        @Param("positionId") positionId: UUID,
    ): List<String>

    /**
     * Finds historical moves played from a specific position ID ordered by total play frequency descending.
     */
    @Query(
        """
        SELECT new com.chessprobe.repository.HistoricalMoveStats(po.movePlayed, COUNT(po.id))
        FROM PositionOccurrence po
        WHERE po.position.id = :positionId
        GROUP BY po.movePlayed
        ORDER BY COUNT(po.id) DESC
        """,
    )
    fun findHistoricalMoveStatsByPositionId(
        @Param("positionId") positionId: UUID,
    ): List<HistoricalMoveStats>

    /**
     * Dynamically aggregates position weaknesses in the database for a specific player and color using a dynamic evaluation loss threshold.
     */
    @Query(
        """
        SELECT new com.chessprobe.repository.WeaknessAggregation(
            p.id,
            p.fen,
            po.playerColor,
            CAST(COUNT(po.id) AS int),
            ea.bestMove,
            ea.baselineEvalCp,
            SUM(CASE WHEN (COALESCE(me.evalLossFromBest, CASE WHEN (ea.bestMoveEvalCp IS NOT NULL AND me.evalCp IS NOT NULL AND (ea.bestMoveEvalCp - me.evalCp) > 0) THEN (ea.bestMoveEvalCp - me.evalCp) / 100.0 ELSE NULL END) >= :minEvalLoss) THEN 1 ELSE 0 END),
            AVG(CASE WHEN (COALESCE(me.evalLossFromBest, CASE WHEN (ea.bestMoveEvalCp IS NOT NULL AND me.evalCp IS NOT NULL AND (ea.bestMoveEvalCp - me.evalCp) > 0) THEN (ea.bestMoveEvalCp - me.evalCp) / 100.0 ELSE NULL END) >= :minEvalLoss) THEN COALESCE(me.evalLossFromBest, CASE WHEN (ea.bestMoveEvalCp IS NOT NULL AND me.evalCp IS NOT NULL AND (ea.bestMoveEvalCp - me.evalCp) > 0) THEN (ea.bestMoveEvalCp - me.evalCp) / 100.0 ELSE NULL END) ELSE NULL END),
            SUM(CASE WHEN (COALESCE(me.evalLossFromBest, CASE WHEN (ea.bestMoveEvalCp IS NOT NULL AND me.evalCp IS NOT NULL AND (ea.bestMoveEvalCp - me.evalCp) > 0) THEN (ea.bestMoveEvalCp - me.evalCp) / 100.0 ELSE NULL END) >= :minEvalLoss) THEN COALESCE(me.evalLossFromBest, CASE WHEN (ea.bestMoveEvalCp IS NOT NULL AND me.evalCp IS NOT NULL AND (ea.bestMoveEvalCp - me.evalCp) > 0) THEN (ea.bestMoveEvalCp - me.evalCp) / 100.0 ELSE 0.0 END) ELSE 0.0 END)
        )
        FROM PositionOccurrence po
        JOIN po.position p
        JOIN EngineAnalysis ea ON ea.position.id = p.id
        LEFT JOIN MoveEvaluation me ON me.engineAnalysis.id = ea.id AND me.move = po.movePlayed
        WHERE po.chessAccount.id = :chessAccountId
          AND (:playerColor = 'BOTH' OR po.playerColor = :playerColor)
        GROUP BY p.id, p.fen, po.playerColor, ea.bestMove, ea.baselineEvalCp
        HAVING COUNT(po.id) >= :minTimesReached
           AND SUM(CASE WHEN (COALESCE(me.evalLossFromBest, CASE WHEN (ea.bestMoveEvalCp IS NOT NULL AND me.evalCp IS NOT NULL AND (ea.bestMoveEvalCp - me.evalCp) > 0) THEN (ea.bestMoveEvalCp - me.evalCp) / 100.0 ELSE NULL END) >= :minEvalLoss) THEN 1 ELSE 0 END) >= :minMistakeCount
        """,
    )
    fun findWeaknessAggregations(
        @Param("chessAccountId") chessAccountId: UUID,
        @Param("playerColor") playerColor: String,
        @Param("minEvalLoss") minEvalLoss: Double,
        @Param("minTimesReached") minTimesReached: Int,
        @Param("minMistakeCount") minMistakeCount: Long,
    ): List<WeaknessAggregation>

    /**
     * Account [chessAccountId]'s occurrences of every position clustered in any of [snapshotIds], newest game first
     * (games without a play date last), then by ply and id; the position is fetched eagerly and the game is not (load
     * the games first, see `GameRepository.findClusteredGames`). The positions are selected by subquery, so the
     * statement does not grow with the number of clusters.
     */
    @Query(
        """
        SELECT po FROM PositionOccurrence po
        JOIN po.game g
        JOIN FETCH po.position
        WHERE po.chessAccount.id = :chessAccountId
          AND po.position.id IN (
              SELECT a.id.positionId FROM PositionClusterAssignment a
              WHERE a.id.snapshotId IN :snapshotIds AND a.clusterId IS NOT NULL
          )
        ORDER BY g.playedAt DESC NULLS LAST, po.plyNumber ASC, po.id ASC
        """,
    )
    fun findClusteredOccurrences(
        @Param("chessAccountId") chessAccountId: UUID,
        @Param("snapshotIds") snapshotIds: Collection<UUID>,
    ): List<PositionOccurrence>
}

/** Number of occurrences of a position for one color in an account. */
data class PositionOccurrenceCount(
    val positionId: UUID,
    val playerColor: String,
    val timesReached: Long,
)

/** How many times a move was played from a position, across all accounts. */
data class HistoricalMoveStats(
    val movePlayed: String,
    val timesPlayed: Long,
)

/**
 * Per-position, per-color weakness aggregate computed in the database by `findWeaknessAggregations`.
 *
 * Every occurrence of an analysed position is counted, whether or not its played move was evaluated. A move's loss is its stored loss from
 * best, or else the positive centipawn drop from the best move divided by 100; a mistake is a loss of at least the
 * query's `minEvalLoss`.
 *
 * [timesReached] counts those occurrences. [baselineEvalCp] is the position evaluation in
 * centipawns, `null` for a mate score. [averageLoss] and [rawTotalLoss] are the mean and summed loss in pawns over
 * the mistakes; [averageLoss] is `null` when there are none.
 */
data class WeaknessAggregation(
    val positionId: UUID,
    val fen: String,
    val playerColor: String,
    val timesReached: Int,
    val bestMove: String?,
    val baselineEvalCp: Int?,
    val mistakeCount: Long,
    val averageLoss: Double?,
    val rawTotalLoss: Double?,
)

/** One occurrence as progress reads it; [playedAt] is null for an undated game. */
data class ProgressOccurrenceRow(
    val positionId: UUID,
    val playerColor: String,
    val movePlayed: String,
    val gameId: UUID,
    val playedAt: Instant?,
)
