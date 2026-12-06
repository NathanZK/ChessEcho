package com.chessprobe.service

import com.chessprobe.config.CONFLICT_SAFE_DATABASES
import com.chessprobe.domain.AppUser
import com.chessprobe.domain.ArchiveDerivedProcessing
import com.chessprobe.domain.ArchiveDerivedStatus
import com.chessprobe.domain.ChessAccount
import com.chessprobe.domain.Game
import com.chessprobe.domain.ImportedArchive
import com.chessprobe.repository.ArchiveDerivedProcessingRepository
import com.chessprobe.repository.GameRepository
import com.chessprobe.service.similarity.DynamicSimilarityCache
import com.chessprobe.service.similarity.PositionSimilarityCache
import org.slf4j.LoggerFactory
import org.springframework.beans.factory.annotation.Value
import org.springframework.dao.DataIntegrityViolationException
import org.springframework.jdbc.datasource.DataSourceUtils
import org.springframework.stereotype.Component
import org.springframework.transaction.UnexpectedRollbackException
import org.springframework.transaction.support.TransactionSynchronization
import org.springframework.transaction.support.TransactionSynchronizationManager
import org.springframework.transaction.support.TransactionTemplate
import java.time.Duration
import java.time.Instant
import java.util.UUID
import javax.sql.DataSource

/**
 * Runs the derived stages of an import (positions and occurrences, puzzle-scheduling events, per-user
 * position stats) over saved games, in batches of `chessprobe.import.derived-game-batch-size`
 * (default [DEFAULT_DERIVED_GAME_BATCH_SIZE], minimum 1).
 *
 * Per-archive work is guarded by an `ArchiveDerivedProcessing` row acting as a 30-minute lease, so
 * concurrent or crashed workers do not process the same archive twice and a completed archive is
 * not reprocessed.
 */
@Component
class DerivedProcessingCoordinator(
    private val archiveDerivedProcessingRepository: ArchiveDerivedProcessingRepository,
    private val gameRepository: GameRepository,
    private val gameParserService: GameParserService,
    private val puzzleSchedulingEventDispatcher: PuzzleSchedulingEventDispatcher,
    private val userPositionStatsBatchService: UserPositionStatsBatchService,
    private val transactionTemplate: TransactionTemplate,
    private val dataSource: DataSource,
    @Value("\${chessprobe.import.derived-game-batch-size:1000}")
    private val derivedGameBatchSize: Int = DEFAULT_DERIVED_GAME_BATCH_SIZE,
    private val positionSimilarityCache: PositionSimilarityCache? = null,
    private val dynamicSimilarityCache: DynamicSimilarityCache? = null,
) {
    private val log = LoggerFactory.getLogger(javaClass)

    /** Runs the derived stages over every game of [archive]; see [processDerivedGames]. */
    fun processDerivedArchive(
        account: ChessAccount,
        initiatingUser: AppUser?,
        archive: ImportedArchive,
    ): Set<UUID> = processDerivedGames(account, initiatingUser, emptyList(), archive)

    /**
     * Runs the derived stages and returns the ids of the positions they touched.
     *
     * With an [archive], its games are loaded from the database (oldest first) and [savedGames] is
     * ignored; the archive's lease is claimed first and an empty set is returned when it is already
     * completed or leased by another live worker. Without one, [savedGames] are processed unguarded.
     * [initiatingUser] (null for guest imports) owns any emitted scheduling events.
     *
     * The lease is renewed after each batch. On failure the claim is marked FAILED (so a later import
     * can retry) and the exception is rethrown.
     */
    fun processDerivedGames(
        account: ChessAccount,
        initiatingUser: AppUser?,
        savedGames: List<Game>,
        archive: ImportedArchive?,
    ): Set<UUID> {
        val claim = archive?.let(::claimDerivedProcessing) ?: if (archive == null) null else return emptySet()

        val games =
            if (archive != null) {
                gameRepository.findAllByImportedArchiveIdOrderByPlayedAtAsc(archive.id)
            } else if (savedGames.isNotEmpty()) {
                savedGames
            } else {
                emptyList()
            }
        val affected = mutableSetOf<UUID>()
        try {
            games.chunked(derivedGameBatchSize.coerceAtLeast(1)).forEach { batch ->
                val ids = gameParserService.parseAndSavePositions(batch)
                // A reopened archive derives all its games again, but only its new ones are scheduling news.
                val derivedThrough = claim?.derivedThrough
                val unscheduled = batch.filter { derivedThrough == null || it.createdAt.isAfter(derivedThrough) }
                puzzleSchedulingEventDispatcher.emitSchedulingEvents(unscheduled, initiatingUser, ids)
                userPositionStatsBatchService.updateUserPositionStats(account, ids)
                if (ids.isNotEmpty()) invalidateSimilarityCachesAfterCommit(account.id)
                affected.addAll(ids)
                claim?.let(::renewDerivedProcessingLease)
            }
            claim?.let(::completeDerivedProcessing)
            return affected
        } catch (ex: Exception) {
            claim?.let { failDerivedProcessing(it, ex) }
            throw ex
        }
    }

    /**
     * Proof of a held derived-processing lease; lease updates are ignored once another worker has
     * re-claimed the record with a different [workerToken].
     *
     * @property processingId id of the `ArchiveDerivedProcessing` row.
     * @property workerToken random token identifying this claim attempt.
     * @property derivedThrough when the archive was last fully derived, or `null` if it never was.
     */
    data class DerivedProcessingClaim(
        val processingId: UUID,
        val workerToken: UUID,
        val derivedThrough: Instant? = null,
    )

    /**
     * Tries to take the derived-processing lease for [archive], creating its record if needed.
     *
     * Returns null when the archive is COMPLETED or PROCESSING under an unexpired lease; otherwise
     * moves it to PROCESSING with a fresh token and 30-minute lease and increments the attempt count
     * (committed in its own transaction). Throws [IllegalStateException] if the record cannot be found.
     */
    fun claimDerivedProcessing(archive: ImportedArchive): DerivedProcessingClaim? {
        ensureDerivedProcessingRecord(archive)
        return transactionTemplate.execute {
            val now = Instant.now()
            val record =
                archiveDerivedProcessingRepository.findByImportedArchiveIdForUpdate(archive.id)
                    ?: throw IllegalStateException(
                        "Derived processing record missing for archive ${archive.id}",
                    )

            when (record.status) {
                ArchiveDerivedStatus.COMPLETED -> return@execute null
                ArchiveDerivedStatus.PROCESSING ->
                    if (record.leaseExpiresAt?.isAfter(now) == true) {
                        return@execute null
                    }
                ArchiveDerivedStatus.PENDING, ArchiveDerivedStatus.FAILED -> Unit
            }

            val workerToken = UUID.randomUUID()
            record.status = ArchiveDerivedStatus.PROCESSING
            record.workerToken = workerToken
            record.attemptCount += 1
            record.lastError = null
            record.startedAt = now
            record.leaseExpiresAt = now.plus(DERIVED_PROCESSING_LEASE)
            // completedAt is kept: it says which games an earlier pass already covered.
            record.updatedAt = now
            archiveDerivedProcessingRepository.saveAndFlush(record)
            DerivedProcessingClaim(record.id, workerToken, record.completedAt)
        }
    }

    /**
     * Makes sure a PENDING derived-processing record exists for [archive], tolerating a concurrent
     * creator (PostgreSQL `ON CONFLICT`, otherwise a swallowed constraint violation).
     *
     * Throws [IllegalStateException] if no record exists afterwards.
     */
    fun ensureDerivedProcessingRecord(archive: ImportedArchive) {
        if (archiveDerivedProcessingRepository.findByImportedArchive(archive) != null) return
        if (supportsConflictSafeInsert()) {
            transactionTemplate.executeWithoutResult {
                archiveDerivedProcessingRepository.insertPendingIfAbsent(
                    UUID.randomUUID(),
                    archive.id,
                    Instant.now(),
                )
            }
        } else {
            try {
                transactionTemplate.executeWithoutResult {
                    archiveDerivedProcessingRepository.saveAndFlush(
                        ArchiveDerivedProcessing(importedArchive = archive),
                    )
                }
            } catch (ex: DataIntegrityViolationException) {
                log.debug("Lost first derived-processing claim for archive {}", archive.id, ex)
            } catch (ex: UnexpectedRollbackException) {
                log.debug("First derived-processing claim for archive {} was rolled back", archive.id, ex)
            }
        }
        if (archiveDerivedProcessingRepository.findByImportedArchive(archive) == null) {
            throw IllegalStateException("Derived processing record missing for archive ${archive.id}")
        }
    }

    /**
     * Returns [archive]'s record to PENDING so games added to it are derived too. Joins the caller's transaction, so
     * the new games and the reopened record commit together; a no-op when the archive has no record yet.
     */
    fun reopenDerivedProcessing(archive: ImportedArchive) {
        val record = archiveDerivedProcessingRepository.findByImportedArchiveIdForUpdate(archive.id) ?: return
        record.status = ArchiveDerivedStatus.PENDING
        record.workerToken = null
        record.leaseExpiresAt = null
        record.updatedAt = Instant.now()
        archiveDerivedProcessingRepository.save(record)
    }

    /**
     * Drops the account's cached similarity indexes once this batch's positions and stats are committed, so a
     * reader cannot rebuild the cache from uncommitted rows. Batches normally commit in their own transactions
     * (no outer transaction), in which case the data is already committed and invalidation is immediate.
     */
    private fun invalidateSimilarityCachesAfterCommit(accountId: UUID) {
        val invalidate = {
            positionSimilarityCache?.invalidate(accountId)
            dynamicSimilarityCache?.invalidate(accountId)
        }
        if (TransactionSynchronizationManager.isSynchronizationActive()) {
            TransactionSynchronizationManager.registerSynchronization(
                object : TransactionSynchronization {
                    override fun afterCommit() {
                        invalidate()
                    }
                },
            )
        } else {
            invalidate()
        }
    }

    /**
     * Extends [claim]'s lease to 30 minutes from now; a no-op if the claim is no longer the active
     * PROCESSING holder.
     */
    fun renewDerivedProcessingLease(claim: DerivedProcessingClaim) {
        transactionTemplate.executeWithoutResult {
            val record = archiveDerivedProcessingRepository.findByIdForUpdate(claim.processingId) ?: return@executeWithoutResult
            if (record.status == ArchiveDerivedStatus.PROCESSING && record.workerToken == claim.workerToken) {
                val now = Instant.now()
                record.leaseExpiresAt = now.plus(DERIVED_PROCESSING_LEASE)
                record.updatedAt = now
                archiveDerivedProcessingRepository.save(record)
            }
        }
    }

    /**
     * Marks the archive COMPLETED and clears the lease; a no-op if [claim] is no longer the active
     * PROCESSING holder.
     */
    fun completeDerivedProcessing(claim: DerivedProcessingClaim) {
        transactionTemplate.executeWithoutResult {
            val record = archiveDerivedProcessingRepository.findByIdForUpdate(claim.processingId) ?: return@executeWithoutResult
            if (record.status == ArchiveDerivedStatus.PROCESSING && record.workerToken == claim.workerToken) {
                val now = Instant.now()
                record.status = ArchiveDerivedStatus.COMPLETED
                record.completedAt = now
                record.leaseExpiresAt = null
                record.updatedAt = now
                archiveDerivedProcessingRepository.save(record)
            }
        }
    }

    /**
     * Marks the archive FAILED with [ex]'s message (or class name) and clears the lease so a later
     * import can retry; a no-op if [claim] is no longer the active PROCESSING holder.
     */
    fun failDerivedProcessing(
        claim: DerivedProcessingClaim,
        ex: Exception,
    ) {
        transactionTemplate.executeWithoutResult {
            val record = archiveDerivedProcessingRepository.findByIdForUpdate(claim.processingId) ?: return@executeWithoutResult
            if (record.status == ArchiveDerivedStatus.PROCESSING && record.workerToken == claim.workerToken) {
                record.status = ArchiveDerivedStatus.FAILED
                record.lastError = ex.message ?: ex.javaClass.simpleName
                record.leaseExpiresAt = null
                record.updatedAt = Instant.now()
                archiveDerivedProcessingRepository.save(record)
            }
        }
    }

    private fun supportsConflictSafeInsert(): Boolean {
        val connection = DataSourceUtils.getConnection(dataSource)
        val supported =
            try {
                connection.metaData.databaseProductName in CONFLICT_SAFE_DATABASES
            } finally {
                DataSourceUtils.releaseConnection(connection, dataSource)
            }
        return supported
    }

    /** Batch-size default and the 30-minute lease stamped on an archive's processing record when a worker claims it. */
    companion object {
        /** Games per derived-processing batch (and transaction) when the property is not set. */
        const val DEFAULT_DERIVED_GAME_BATCH_SIZE = 1000
        private val DERIVED_PROCESSING_LEASE = Duration.ofMinutes(30)
    }
}
