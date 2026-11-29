package com.chessprobe.service

import com.chessprobe.domain.ChessAccount
import com.chessprobe.domain.Position
import com.chessprobe.domain.UserPositionStats
import com.chessprobe.repository.PositionOccurrenceCount
import com.chessprobe.repository.PositionOccurrenceRepository
import com.chessprobe.repository.PositionRepository
import com.chessprobe.repository.UserPositionStatsRepository
import org.springframework.stereotype.Component
import org.springframework.transaction.support.TransactionTemplate
import java.time.Instant
import java.util.UUID

/** Keeps per-account `UserPositionStats.timesReached` in sync with stored position occurrences after an import. */
@Component
class UserPositionStatsBatchService(
    private val positionOccurrenceRepository: PositionOccurrenceRepository,
    private val userPositionStatsRepository: UserPositionStatsRepository,
    private val positionRepository: PositionRepository,
    private val transactionTemplate: TransactionTemplate,
) {
    /**
     * Recounts occurrences of [affectedPositionIds] for [account] (per position and colour) and upserts the matching
     * stats rows, in batches of 1 000 positions, each in its own transaction. No-op for an empty set.
     *
     * @throws IllegalStateException when a counted position id has no `Position` row.
     */
    fun updateUserPositionStats(
        account: ChessAccount,
        affectedPositionIds: Set<UUID>,
    ) {
        if (affectedPositionIds.isEmpty()) return

        val positionIdBatches = affectedPositionIds.chunked(DEFAULT_STATS_BATCH_SIZE)
        for (batch in positionIdBatches) {
            updateStatsBatch(account, batch.toSet())
        }
    }

    private fun updateStatsBatch(
        account: ChessAccount,
        batchSet: Set<UUID>,
    ) {
        transactionTemplate.executeWithoutResult {
            val occurrenceCounts =
                positionOccurrenceRepository.countOccurrencesByAccountAndPositions(
                    account.id,
                    batchSet,
                )

            val existingStats =
                userPositionStatsRepository.findByChessAccountIdAndPositionIdIn(
                    account.id,
                    batchSet,
                )
            val existingStatsMap = existingStats.associateBy { "${it.chessAccount.id}-${it.position.id}-${it.playerColor}" }
            val positions = positionRepository.findAllById(batchSet).associateBy { it.id }

            val statsUpdates =
                occurrenceCounts.map { count ->
                    buildOrUpdateStat(account, count, existingStatsMap, positions)
                }

            if (statsUpdates.isNotEmpty()) {
                userPositionStatsRepository.saveAll(statsUpdates)
            }
        }
    }

    private fun buildOrUpdateStat(
        account: ChessAccount,
        count: PositionOccurrenceCount,
        existingStatsMap: Map<String, UserPositionStats>,
        positions: Map<UUID, Position>,
    ): UserPositionStats {
        val key = "${account.id}-${count.positionId}-${count.playerColor}"
        val existing = existingStatsMap[key]

        return if (existing != null) {
            existing.timesReached = count.timesReached.toInt()
            existing.updatedAt = Instant.now()
            existing
        } else {
            val position =
                positions[count.positionId]
                    ?: throw IllegalStateException("Position not found: ${count.positionId}")
            UserPositionStats(
                chessAccount = account,
                position = position,
                playerColor = count.playerColor,
                timesReached = count.timesReached.toInt(),
                updatedAt = Instant.now(),
            )
        }
    }

    /** Number of affected positions whose stats are recomputed per batch. */
    companion object {
        private const val DEFAULT_STATS_BATCH_SIZE = 1000
    }
}
