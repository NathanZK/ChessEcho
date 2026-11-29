package com.chessprobe.repository

import com.chessprobe.domain.UserPositionStats
import org.springframework.data.jpa.repository.JpaRepository
import java.util.UUID

/**
 * Persistence for [UserPositionStats], queried by account, position and color.
 *
 * `playerColor` arguments are matched literally against the stored `WHITE`, `BLACK` or `BOTH` value; `BOTH` is a
 * row of its own, not a wildcard.
 */
interface UserPositionStatsRepository : JpaRepository<UserPositionStats, UUID> {
    /**
     * The stats row for one account, position and [playerColor] (unique by schema), or `null` if none was
     * recorded.
     */
    fun findByChessAccountIdAndPositionIdAndPlayerColor(
        chessAccountId: UUID,
        positionId: UUID,
        playerColor: String,
    ): UserPositionStats?

    /** All stats rows of account [chessAccountId] as [playerColor], in no defined order. */
    fun findByChessAccountIdAndPlayerColor(
        chessAccountId: UUID,
        playerColor: String,
    ): List<UserPositionStats>

    /** Stats rows of account [chessAccountId] for [positionIds], rows of every color value. */
    fun findByChessAccountIdAndPositionIdIn(
        chessAccountId: UUID,
        positionIds: Set<UUID>,
    ): List<UserPositionStats>

    /** Stats rows of account [chessAccountId] as [playerColor] reached at least [minTimesReached] times, unordered. */
    fun findByChessAccountIdAndPlayerColorAndTimesReachedGreaterThanEqual(
        chessAccountId: UUID,
        playerColor: String,
        minTimesReached: Int,
    ): List<UserPositionStats>
}
