package com.chessprobe.repository

import com.chessprobe.domain.EngineAnalysis
import org.springframework.data.jpa.repository.JpaRepository
import org.springframework.data.jpa.repository.Modifying
import org.springframework.data.jpa.repository.Query
import org.springframework.data.repository.query.Param
import org.springframework.stereotype.Repository
import java.util.UUID

/** Persistence for [EngineAnalysis] rows and their [com.chessprobe.domain.MoveEvaluation]s, keyed by position. */
@Repository
interface EngineAnalysisRepository : JpaRepository<EngineAnalysis, UUID> {
    /**
     * Finds the engine analysis record for a given position ID.
     */
    fun findByPositionId(positionId: UUID): EngineAnalysis?

    /** How many of [positionIds] have an engine analysis. [positionIds] must not be empty. */
    @Query("SELECT COUNT(e) FROM EngineAnalysis e WHERE e.position.id IN :positionIds")
    fun countAnalysedPositions(
        @Param("positionIds") positionIds: Collection<UUID>,
    ): Long

    /**
     * Finds the engine analysis record along with its moveEvaluations in a single query.
     */
    @Query("SELECT e FROM EngineAnalysis e LEFT JOIN FETCH e.moveEvaluations WHERE e.position.id = :positionId")
    fun findByPositionIdWithMoveEvaluations(
        @Param("positionId") positionId: UUID,
    ): EngineAnalysis?

    /**
     * Batch finds engine analysis records along with their moveEvaluations for a set of position IDs.
     */
    @Query(
        "SELECT DISTINCT e FROM EngineAnalysis e LEFT JOIN FETCH e.moveEvaluations WHERE e.position.id IN :positionIds ORDER BY e.id ASC",
    )
    fun findByPositionIdInWithMoveEvaluations(
        @Param("positionIds") positionIds: Set<UUID>,
    ): List<EngineAnalysis>

    /**
     * Analyses, with their move evaluations, of every position clustered in any of [snapshotIds].
     */
    @Query(
        "SELECT DISTINCT e FROM EngineAnalysis e LEFT JOIN FETCH e.moveEvaluations WHERE e.position.id IN " +
            "(SELECT a.id.positionId FROM PositionClusterAssignment a " +
            "WHERE a.id.snapshotId IN :snapshotIds AND a.clusterId IS NOT NULL)",
    )
    fun findClusteredWithMoveEvaluations(
        @Param("snapshotIds") snapshotIds: Collection<UUID>,
    ): List<EngineAnalysis>

    /**
     * Finds all moves that have already been evaluated for a position ID.
     */
    @Query("SELECT me.move FROM MoveEvaluation me WHERE me.engineAnalysis.position.id = :positionId")
    fun findEvaluatedMovesByPositionId(
        @Param("positionId") positionId: UUID,
    ): List<String>

    /**
     * Finds the engine analysis record by its own ID along with its moveEvaluations in a single query.
     *
     * Used to re-read authoritative, freshly-committed state after conflict-safe child inserts, rather
     * than trusting each insert's own return value: `ON CONFLICT ... DO NOTHING` reports whether *this*
     * call's row was the one written, not whether the row exists (a concurrent writer may have won).
     */
    @Query("SELECT e FROM EngineAnalysis e LEFT JOIN FETCH e.moveEvaluations WHERE e.id = :id")
    fun findByIdWithMoveEvaluations(
        @Param("id") id: UUID,
    ): EngineAnalysis?

    /**
     * Idempotently inserts a single [com.chessprobe.domain.MoveEvaluation] row, relying on the
     * `(engine_analysis_id, move)` unique constraint to make a concurrent insert of the same move a
     * no-op rather than a thrown exception. This lets independently-racing workers converge on one
     * authoritative row for a given move without either caller's transaction being poisoned by the
     * conflict, and without ever reassigning/cascading a stale fetched [com.chessprobe.domain.EngineAnalysis]
     * `moveEvaluations` collection (which would risk deleting a sibling worker's concurrently-inserted
     * row via `orphanRemoval`).
     *
     * @return the number of rows actually inserted: 1 if this call won the race for `move`, 0 if another
     *         writer already persisted it.
     */
    @Modifying(clearAutomatically = true, flushAutomatically = true)
    @Query(
        value = """
            INSERT INTO engine_move_evaluation (id, engine_analysis_id, move, eval_cp, eval_mate, eval_loss_from_best)
            VALUES (:id, :engineAnalysisId, :move, :evalCp, :evalMate, :evalLossFromBest)
            ON CONFLICT (engine_analysis_id, move) DO NOTHING
        """,
        nativeQuery = true,
    )
    fun insertMoveEvaluationIfAbsent(
        @Param("id") id: UUID,
        @Param("engineAnalysisId") engineAnalysisId: UUID,
        @Param("move") move: String,
        @Param("evalCp") evalCp: Int?,
        @Param("evalMate") evalMate: Int? = null,
        @Param("evalLossFromBest") evalLossFromBest: Double?,
    ): Int

    /** Records that the position's analysis now covers [multiPv] engine candidates; never lowers it. */
    @Modifying
    @Query(
        "UPDATE EngineAnalysis a SET a.multiPv = :multiPv " +
            "WHERE a.position.id = :positionId AND (a.multiPv IS NULL OR a.multiPv < :multiPv)",
    )
    fun recordAnalyzedMultiPv(
        @Param("positionId") positionId: UUID,
        @Param("multiPv") multiPv: Int,
    ): Int
}
