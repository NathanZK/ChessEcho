package com.chessprobe.repository

import com.chessprobe.domain.AccountConnection
import org.springframework.data.jpa.repository.JpaRepository
import java.util.UUID

/**
 * Persistence for [AccountConnection]s, used to check which chess account a user has claimed and whether an account
 * is claimed by anyone.
 */
interface AccountConnectionRepository : JpaRepository<AccountConnection, UUID> {
    /** The single account connection of user [appUserId] (one per user by schema), or `null` if they have none. */
    fun findByAppUserId(appUserId: UUID): AccountConnection?

    /** Whether the user holds a connection to any account. */
    fun existsByAppUserId(appUserId: UUID): Boolean

    /** Whether user [appUserId] has claimed chess account [chessAccountId]. */
    fun existsByAppUserIdAndChessAccountId(
        appUserId: UUID,
        chessAccountId: UUID,
    ): Boolean

    /** Whether any user has claimed chess account [chessAccountId]. */
    fun existsByChessAccountId(chessAccountId: UUID): Boolean
}
