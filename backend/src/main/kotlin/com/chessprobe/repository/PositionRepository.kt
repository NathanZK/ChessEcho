package com.chessprobe.repository

import com.chessprobe.domain.Position
import org.springframework.data.domain.Pageable
import org.springframework.data.jpa.repository.JpaRepository
import org.springframework.data.jpa.repository.Modifying
import org.springframework.data.jpa.repository.Query
import org.springframework.data.repository.query.Param
import java.time.Instant
import java.util.UUID

/**
 * Persistence for [Position]s, deduplicated by hash (unique by schema), plus queries that select positions still
 * needing engine analysis or continuation work.
 */
interface PositionRepository : JpaRepository<Position, UUID> {
    /** The position stored under [hash], or `null` if it was never seen. */
    fun findByHash(hash: String): Position?

    /**
     * Inserts a position unless one with [hash] already exists.
     *
     * Returns 1 when inserted and 0 when the hash exists (PostgreSQL `ON CONFLICT (hash) DO NOTHING`), in which case
     * the stored [fen] is left unchanged. Flushes pending changes first and clears the persistence context afterwards,
     * so previously loaded entities are detached.
     */
    @Modifying(clearAutomatically = true, flushAutomatically = true)
    @Query(
        value = """
            INSERT INTO position (id, hash, fen, created_at)
            VALUES (:id, :hash, :fen, :createdAt)
            ON CONFLICT (hash) DO NOTHING
        """,
        nativeQuery = true,
    )
    fun insertIfAbsent(
        id: UUID,
        hash: String,
        fen: String,
        createdAt: Instant,
    ): Int

    /** The stored positions among [hashes], in no defined order; unknown hashes are simply missing. */
    @Query("SELECT p FROM Position p WHERE p.hash IN :hashes")
    fun findByHashIn(hashes: List<String>): List<Position>

    /**
     * Positions with no engine analysis yet that occur at least [minOccurrences] times across all games.
     *
     * The query has no `ORDER BY`, so which positions fill a [pageable] page is unspecified.
     */
    @Query(
        """
        SELECT p FROM Position p
        WHERE p.id NOT IN (SELECT e.position.id FROM EngineAnalysis e)
        AND (SELECT COUNT(o) FROM PositionOccurrence o WHERE o.position.id = p.id) >= :minOccurrences
    """,
    )
    fun findUnanalyzedCandidatePositions(
        minOccurrences: Long,
        pageable: org.springframework.data.domain.Pageable,
    ): List<Position>

    /**
     * Finds Position entities among the provided set that have reached the minimum occurrence threshold,
     * calculated by aggregating UserPositionStats.timesReached across accounts and colors.
     */
    @Query(
        """
        SELECT p
        FROM Position p
        WHERE p.id IN (
            SELECT ups.position.id
            FROM UserPositionStats ups
            WHERE ups.position.id IN :positionIds
              AND ups.timesReached >= :minOccurrences
        )
        """,
    )
    fun findQualifyingPositions(
        positionIds: Set<UUID>,
        minOccurrences: Long,
    ): List<Position>

    /**
     * Positions with a continuation request for [configHash] that are still workable, oldest positions first.
     *
     * A position is excluded once any of its artifacts for [configHash] is completed, is pending under a lease that
     * has not expired at [now], or has used [maxRetries] retries. Rows are neither locked nor leased by this query.
     */
    @Query(
        """
        SELECT p FROM Position p
        WHERE EXISTS (
            SELECT 1 FROM PositionContinuationArtifact requested
            WHERE requested.positionId = p.id AND requested.configHash = :configHash
        )
        AND NOT EXISTS (
            SELECT 1 FROM PositionContinuationArtifact a
            WHERE a.positionId = p.id
              AND a.configHash = :configHash
              AND (
                a.status = com.chessprobe.domain.clustering.PositionContinuationStatus.COMPLETED
                OR (a.status = com.chessprobe.domain.clustering.PositionContinuationStatus.PENDING AND a.leaseExpiresAt >= :now)
                OR a.retryCount >= :maxRetries
              )
        )
        ORDER BY p.createdAt ASC
        """,
    )
    fun findEligiblePositionsForContinuation(
        @Param("configHash") configHash: String,
        @Param("now") now: Instant,
        @Param("maxRetries") maxRetries: Int,
        pageable: Pageable,
    ): List<Position>
}
