package com.chessprobe.repository

import com.chessprobe.domain.ArchiveDerivedProcessing
import com.chessprobe.domain.ArchiveDerivedStatus
import com.chessprobe.domain.ImportedArchive
import jakarta.persistence.LockModeType
import org.springframework.data.jpa.repository.JpaRepository
import org.springframework.data.jpa.repository.Lock
import org.springframework.data.jpa.repository.Modifying
import org.springframework.data.jpa.repository.Query
import org.springframework.data.repository.query.Param
import java.time.Instant
import java.util.UUID

/** Derived-processing status of one imported archive, labelled with the archive's `YYYY-MM` month. */
data class ArchiveDerivedStatusView(
    val yearMonth: String,
    val status: ArchiveDerivedStatus,
)

/**
 * Persistence for [ArchiveDerivedProcessing] claims, at most one per imported archive.
 *
 * The `ForUpdate` lookups take pessimistic write locks and must run inside a transaction.
 */
interface ArchiveDerivedProcessingRepository : JpaRepository<ArchiveDerivedProcessing, UUID> {
    /**
     * Creates a `PENDING` record with zero attempts for archive [importedArchiveId] unless one already exists.
     *
     * Returns 1 when inserted and 0 when the archive already had a record (PostgreSQL `ON CONFLICT DO NOTHING`).
     * Flushes pending changes before running and clears the persistence context afterwards, so previously loaded
     * entities are detached.
     */
    @Modifying(clearAutomatically = true, flushAutomatically = true)
    @Query(
        value = """
            INSERT INTO archive_derived_processing (id, imported_archive_id, status, attempt_count, updated_at)
            VALUES (:id, :importedArchiveId, 'PENDING', 0, :updatedAt)
            ON CONFLICT (imported_archive_id) DO NOTHING
        """,
        nativeQuery = true,
    )
    fun insertPendingIfAbsent(
        @Param("id") id: UUID,
        @Param("importedArchiveId") importedArchiveId: UUID,
        @Param("updatedAt") updatedAt: Instant,
    ): Int

    /** The record for [importedArchive], unlocked, or `null` if none was created yet. */
    fun findByImportedArchive(importedArchive: ImportedArchive): ArchiveDerivedProcessing?

    /** The record for archive [importedArchiveId] under a pessimistic write lock, or `null` if none exists. */
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("SELECT p FROM ArchiveDerivedProcessing p WHERE p.importedArchive.id = :importedArchiveId")
    fun findByImportedArchiveIdForUpdate(
        @Param("importedArchiveId") importedArchiveId: UUID,
    ): ArchiveDerivedProcessing?

    /**
     * Derived-processing status paired with the archive month it belongs to, so
     * callers can scope the result to a specific requested month range without
     * traversing a lazy association outside a transaction.
     */
    @Query(
        """
        SELECT new com.chessprobe.repository.ArchiveDerivedStatusView(a.yearMonth, p.status)
        FROM ArchiveDerivedProcessing p
        JOIN p.importedArchive a
        WHERE a.chessAccount.id = :chessAccountId
        """,
    )
    fun findDerivedStatusesByChessAccountId(
        @Param("chessAccountId") chessAccountId: UUID,
    ): List<ArchiveDerivedStatusView>

    /** All records, across every account, whose status is one of [statuses], unlocked and in no defined order. */
    fun findByStatusIn(statuses: Collection<ArchiveDerivedStatus>): List<ArchiveDerivedProcessing>

    /** The record [id] under a pessimistic write lock, or `null` if absent. */
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("SELECT p FROM ArchiveDerivedProcessing p WHERE p.id = :id")
    fun findByIdForUpdate(
        @Param("id") id: UUID,
    ): ArchiveDerivedProcessing?
}
