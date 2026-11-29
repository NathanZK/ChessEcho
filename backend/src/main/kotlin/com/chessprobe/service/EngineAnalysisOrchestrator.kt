package com.chessprobe.service

import com.chessprobe.repository.PositionRepository
import org.slf4j.LoggerFactory
import org.springframework.beans.factory.annotation.Value
import org.springframework.stereotype.Service
import java.util.UUID

/**
 * Selects which import-affected positions deserve Stockfish analysis and runs it one position at a
 * time, synchronously on the calling thread.
 *
 * Only positions with at least `chess.analysis.min-occurrences` (default [DEFAULT_MIN_OCCURRENCES])
 * occurrences are analyzed, to spend engine time on recurring positions.
 */
@Service
class EngineAnalysisOrchestrator(
    private val positionRepository: PositionRepository,
    private val engineAnalysisService: EngineAnalysisService,
    @Value("\${chess.analysis.min-occurrences:5}")
    private val minOccurrences: Long = DEFAULT_MIN_OCCURRENCES,
) {
    private val log = LoggerFactory.getLogger(javaClass)

    /** Defaults applied when the corresponding configuration property is unset. */
    companion object {
        /** Minimum stored occurrences a position needs before it is analyzed, when the property is unset. */
        const val DEFAULT_MIN_OCCURRENCES = 5L
    }

    /**
     * Determines which affected positions meet the minimum occurrence threshold
     * using a single batch query, then delegates analysis per position with isolated failure handling.
     *
     * A failure on one position is logged and recorded in [AnalysisOutcome.failedPositionIds]; it never
     * aborts the others and is not rethrown.
     *
     * @param affectedPositionIds Set of distinct position IDs to analyze.
     * @param analysisMultiPv Optional MultiPV override; null uses the engine default.
     * @param beforeEachPosition Progress hook run before every position; an exception from it aborts the run.
     */
    fun analyzeAffectedPositions(
        affectedPositionIds: Set<UUID>,
        analysisMultiPv: Int? = null,
        beforeEachPosition: () -> Unit = {},
    ): AnalysisOutcome {
        if (affectedPositionIds.isEmpty()) return AnalysisOutcome()

        val batchSize = 1000
        val qualifyingPositions = mutableListOf<com.chessprobe.domain.Position>()
        for (batch in affectedPositionIds.chunked(batchSize)) {
            qualifyingPositions.addAll(positionRepository.findQualifyingPositions(batch.toSet(), minOccurrences))
        }

        if (qualifyingPositions.isEmpty()) {
            log.info("No affected positions met the minimum occurrence threshold of $minOccurrences")
            return AnalysisOutcome()
        }

        log.info("Found ${qualifyingPositions.size} qualifying positions for engine analysis")

        val failedPositionIds = mutableSetOf<UUID>()
        for (position in qualifyingPositions) {
            beforeEachPosition()
            try {
                if (analysisMultiPv == null) {
                    engineAnalysisService.analyzePosition(position)
                } else {
                    engineAnalysisService.analyzePosition(position, analysisMultiPv)
                }
            } catch (ex: Exception) {
                failedPositionIds += position.id
                log.error("Failed to perform engine analysis for position ${position.id}", ex)
            }
        }
        return AnalysisOutcome(failedPositionIds)
    }
}

/**
 * Result of [EngineAnalysisOrchestrator.analyzeAffectedPositions].
 *
 * @property failedPositionIds qualifying positions whose analysis threw; empty when all succeeded or
 * nothing qualified.
 */
data class AnalysisOutcome(
    val failedPositionIds: Set<UUID> = emptySet(),
)
