package com.chessprobe.service.similarity

import com.chessprobe.domain.Position
import com.chessprobe.domain.clustering.PositionContinuationStatus
import com.chessprobe.domain.clustering.TacticalResolutionStatus
import com.chessprobe.domain.continuation.SearchStatus
import com.chessprobe.repository.PositionRepository
import com.chessprobe.repository.clustering.ContinuationState
import com.chessprobe.repository.clustering.PositionContinuationArtifactRepository
import com.chessprobe.service.clustering.DynamicContinuationCoordinator
import com.chessprobe.service.clustering.QueryResolveOutcome
import com.chessprobe.service.clustering.TacticalContinuation
import com.chessprobe.similarity.DynamicTacticalScorer
import com.chessprobe.similarity.PositionDocument
import com.github.bhlangonijr.chesslib.Board
import org.springframework.stereotype.Component
import org.springframework.transaction.support.TransactionTemplate
import java.time.Instant
import java.util.UUID

/** Where a dynamic search's query tokens came from. */
enum class QueryTokensSource {
    /** A stored continuation artifact; no engine call was made for the query. */
    STORED,

    /** The engine, during this search. */
    ENGINE,
}

/**
 * A query position's dynamic tokens, or why there are none.
 *
 * With a [fallbackReason] (`CAPACITY_EXCEEDED`, `ENGINE_FAILED`, `NO_QUERY_PV` or `NO_DYNAMIC_TOKENS`) the [tokens] are
 * empty; [source] is `null` when the engine was needed and did not answer. [moves] is the resolved line in UCI and
 * [depth] the nominal search depth in plies.
 */
data class QueryTokens(
    val tokens: Map<String, Double> = emptyMap(),
    val moves: List<String> = emptyList(),
    val depth: Int = 0,
    val source: QueryTokensSource? = null,
    val fallbackReason: String? = null,
) {
    /** Engine status to report for the query position; `null` when no search was attempted. */
    val status: SearchStatus?
        get() =
            when (fallbackReason) {
                "CAPACITY_EXCEEDED" -> null
                "ENGINE_FAILED", "NO_QUERY_PV" -> SearchStatus.FAILED
                else -> SearchStatus.COMPLETED
            }
}

/**
 * Gives a dynamic search its query position's tokens the way the corpus gets them: from the position's stored
 * depth-10 continuation, or, when none can be used, by resolving it the same way and saving it on the shared `position`
 * row (created for a FEN never seen). Two searches for one position resolve it once: the second waits for the first.
 *
 * Takes an engine permit only to run the engine. Must not be called inside a database transaction.
 */
@Component
class DynamicQueryResolver(
    private val positionRepository: PositionRepository,
    private val artifactRepository: PositionContinuationArtifactRepository,
    private val coordinator: DynamicContinuationCoordinator,
    private val dynamicScorer: DynamicTacticalScorer,
    private val concurrencyManager: SimilarityConcurrencyManager,
    private val validator: FenPositionValidator,
    private val transactionTemplate: TransactionTemplate,
) {
    /** Tokens for [validFen], already validated by [FenPositionValidator.validateOrthodoxFen]. */
    fun resolve(validFen: String): QueryTokens {
        // A finished game has no line; a nominal search would abort and read as an engine failure.
        val board = Board().apply { loadFromFen(validFen) }
        if (board.isMated || board.isStaleMate) {
            return QueryTokens(source = QueryTokensSource.ENGINE, fallbackReason = "NO_QUERY_PV")
        }

        val requestedAt = Instant.now()
        val position = positionRepository.findByHash(validator.positionHash(validFen))
        val state = position?.let { stateOf(it.id) }
        return when {
            position != null && state != null && state.isResolved() -> stored(position, state)
            position != null && state.isLeased() -> awaitHolder(position, requestedAt)
            else -> resolveLive(validFen, position, requestedAt)
        }
    }

    private fun resolveLive(
        validFen: String,
        known: Position?,
        requestedAt: Instant,
    ): QueryTokens {
        var held: Position? = null
        val tokens =
            concurrencyManager.withPermitOrFallback(
                onPermitAcquired = {
                    val position = known ?: createPosition(validFen)
                    when (val outcome = coordinator.resolveForQuery(position, requestedAt)) {
                        QueryResolveOutcome.Held -> null.also { held = position }
                        is QueryResolveOutcome.Ran -> computed(position, outcome.continuation)
                    }
                },
                onCapacityExceeded = { QueryTokens(fallbackReason = "CAPACITY_EXCEEDED") },
            )
        // Waiting happens after the permit is given back.
        return tokens ?: awaitHolder(requireNotNull(held), requestedAt)
    }

    private fun awaitHolder(
        position: Position,
        requestedAt: Instant,
    ): QueryTokens {
        val deadline = requestedAt.plusSeconds(DynamicContinuationCoordinator.LEASE_DURATION_SECONDS)
        while (Instant.now().isBefore(deadline)) {
            val state = stateOf(position.id)
            when {
                state != null && state.isResolved() -> return stored(position, state)
                state.isLeased() -> Thread.sleep(WAIT_POLL_MS)
                // A lease that ran out was left by a holder that died: take the row over.
                state == null || state.leaseExpiresAt != null || state.status == PositionContinuationStatus.PENDING ->
                    return resolveLive(position.fen, position, requestedAt)
                state.status == PositionContinuationStatus.COMPLETED -> return stored(position, state)
                else -> return QueryTokens(fallbackReason = "ENGINE_FAILED")
            }
        }
        return QueryTokens(fallbackReason = "ENGINE_FAILED")
    }

    /** The row for a FEN never seen. Rows are shared, so the typed move counters are not stored. */
    private fun createPosition(validFen: String): Position {
        val hash = validator.positionHash(validFen)
        val fen = "${PositionDocument.canonicalizeFen(validFen)} 0 1"
        transactionTemplate.executeWithoutResult { positionRepository.insertIfAbsent(UUID.randomUUID(), hash, fen, Instant.now()) }
        return requireNotNull(positionRepository.findByHash(hash)) { "Position row is missing after insert" }
    }

    private fun stateOf(positionId: UUID): ContinuationState? = artifactRepository.findState(positionId, coordinator.defaultConfigHash)

    private fun ContinuationState?.isLeased(): Boolean = this?.leaseExpiresAt?.isAfter(Instant.now()) == true

    private fun ContinuationState.isResolved(): Boolean =
        status == PositionContinuationStatus.COMPLETED &&
            (
                resolutionStatus == TacticalResolutionStatus.RESOLVED_QUIET ||
                    resolutionStatus == TacticalResolutionStatus.RESOLVED_TERMINAL
            )

    private fun stored(
        position: Position,
        state: ContinuationState,
    ): QueryTokens =
        tokensFrom(
            position.fen,
            state.resolvedMoves.orEmpty(),
            state.achievedDepth ?: 0,
            QueryTokensSource.STORED,
            state.isResolved(),
        )

    private fun computed(
        position: Position,
        continuation: TacticalContinuation?,
    ): QueryTokens =
        if (continuation == null) {
            QueryTokens(fallbackReason = "ENGINE_FAILED")
        } else {
            tokensFrom(
                position.fen,
                continuation.resolvedMoves.joinToString(" "),
                continuation.achievedDepth,
                QueryTokensSource.ENGINE,
                continuation.resolutionStatus != TacticalResolutionStatus.INCOMPLETE_LIMIT,
            )
        }

    /** An unfinished line gives no tokens, as in the corpus. */
    private fun tokensFrom(
        fen: String,
        resolvedMoves: String,
        depth: Int,
        source: QueryTokensSource,
        resolved: Boolean,
    ): QueryTokens {
        val moves = resolvedMoves.split(" ").filter(String::isNotBlank)
        val tokens =
            if (resolved && moves.isNotEmpty()) {
                dynamicScorer.extractDynamicTokensFromResolved(fen, resolvedMoves)
            } else {
                emptyMap()
            }
        val reason =
            when {
                moves.isEmpty() -> "NO_QUERY_PV"
                tokens.isEmpty() -> "NO_DYNAMIC_TOKENS"
                else -> null
            }
        return QueryTokens(tokens, moves, depth, source, reason)
    }

    private companion object {
        const val WAIT_POLL_MS = 200L
    }
}
