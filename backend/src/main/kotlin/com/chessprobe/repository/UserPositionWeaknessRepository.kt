package com.chessprobe.repository

import com.chessprobe.domain.UserPositionWeakness
import org.springframework.data.jpa.repository.JpaRepository
import org.springframework.data.jpa.repository.Query
import java.util.UUID

/**
 * Persistence for [UserPositionWeakness] rows, queried by account, position and color.
 *
 * `playerColor` arguments are matched literally against the stored `WHITE`, `BLACK` or `BOTH` value.
 */
interface UserPositionWeaknessRepository : JpaRepository<UserPositionWeakness, UUID> {
    /**
     * Weaknesses of account [chessAccountId] as [playerColor] with at least [mistakeCount] mistakes, highest
     * priority first (PostgreSQL sorts rows with a `null` priority ahead of all others).
     */
    fun findByChessAccountIdAndPlayerColorAndMistakeCountGreaterThanEqualOrderByPriorityDesc(
        chessAccountId: UUID,
        playerColor: String,
        mistakeCount: Int,
    ): List<UserPositionWeakness>

    /** The weakness row for one account, position and [playerColor] (unique by schema), or `null` if none exists. */
    fun findByChessAccountIdAndPositionIdAndPlayerColor(
        chessAccountId: UUID,
        positionId: UUID,
        playerColor: String,
    ): UserPositionWeakness?

    /** Same lookup as [findByChessAccountIdAndPositionIdAndPlayerColor], written as an explicit JPQL query. */
    @Query(
        """
        SELECT upw FROM UserPositionWeakness upw
        WHERE upw.chessAccount.id = :chessAccountId
        AND upw.position.id = :positionId
        AND upw.playerColor = :playerColor
        """,
    )
    fun findByAccountPositionAndColor(
        chessAccountId: UUID,
        positionId: UUID,
        playerColor: String,
    ): UserPositionWeakness?
}
