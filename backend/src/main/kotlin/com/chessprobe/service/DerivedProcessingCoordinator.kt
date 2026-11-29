package com.chessprobe.service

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

    fun processDerivedArchive(
        account: ChessAccount,
        initiatingUser: AppUser?,
        archive: ImportedArchive,
    ): Set<UUID> = processDerivedGames(account, initiatingUser, emptyList(), archive)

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
                puzzleSchedulingEventDispatcher.emitSchedulingEvents(batch, initiatingUser, ids)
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

    data class DerivedProcessingClaim(
        val processingId: UUID,
        val workerToken: UUID,
    )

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
            record.completedAt = null
            record.updatedAt = now
            archiveDerivedProcessingRepository.saveAndFlush(record)
            DerivedProcessingClaim(record.id, workerToken)
        }
    }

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
                connection.metaData.databaseProductName == "PostgreSQL"
            } finally {
                DataSourceUtils.releaseConnection(connection, dataSource)
            }
        return supported
    }

    companion object {
        const val DEFAULT_DERIVED_GAME_BATCH_SIZE = 1000
        private val DERIVED_PROCESSING_LEASE = Duration.ofMinutes(30)
    }
}
