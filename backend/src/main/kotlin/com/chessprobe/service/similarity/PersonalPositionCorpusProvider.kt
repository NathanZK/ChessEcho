package com.chessprobe.service.similarity

import com.chessprobe.domain.ChessAccount
import com.chessprobe.repository.PositionOccurrenceRepository
import com.chessprobe.similarity.PositionDocument
import com.chessprobe.similarity.PositionTokenExtractor
import org.springframework.stereotype.Component
import org.springframework.transaction.annotation.Transactional

/**
 * Source of the static (structural token) similarity corpus for one account.
 */
interface PersonalPositionCorpusProvider {
    /**
     * Returns one tokenized [PositionDocument] per distinct position the [account] has played; empty when
     * the account has no positions.
     */
    fun loadPersonalPositions(account: ChessAccount): List<PositionDocument>
}

/**
 * Database-backed [PersonalPositionCorpusProvider] that tokenizes the account's positions with
 * [PositionTokenExtractor] (including reachability tokens) inside a read-only transaction.
 */
@Component
class JpaPersonalPositionCorpusProvider(
    private val occurrenceRepository: PositionOccurrenceRepository,
    private val tokenExtractor: PositionTokenExtractor,
) : PersonalPositionCorpusProvider {
    @Transactional(readOnly = true)
    override fun loadPersonalPositions(account: ChessAccount): List<PositionDocument> {
        val positions = occurrenceRepository.findDistinctPositionsByChessAccountId(account.id)
        return positions.map { pos ->
            tokenExtractor.extractDocument(pos.id, pos.fen, includeReachability = true)
        }
    }
}
