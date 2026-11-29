package com.chessprobe.repository

import com.chessprobe.domain.ChessAccount
import jakarta.persistence.LockModeType
import org.springframework.data.jpa.repository.JpaRepository
import org.springframework.data.jpa.repository.Lock
import org.springframework.data.jpa.repository.Query
import org.springframework.data.repository.query.Param
import java.util.UUID

/**
 * Persistence for [ChessAccount]s.
 *
 * Platform and username lookups are case-insensitive; the schema keeps `(lower(platform), lower(username))` unique.
 * The `ForUpdate` lookups take pessimistic write locks and must run inside a transaction.
 */
interface ChessAccountRepository : JpaRepository<ChessAccount, UUID> {
    /** Accounts matching [platform] and [username] case-insensitively, newest first; empty when none match. */
    @Query(
        "SELECT ca FROM ChessAccount ca " +
            "WHERE LOWER(ca.platform) = LOWER(:platform) " +
            "AND LOWER(ca.username) = LOWER(:username) " +
            "ORDER BY ca.createdAt DESC",
    )
    fun findByPlatformAndUsernameAll(
        @Param("platform") platform: String,
        @Param("username") username: String,
    ): List<ChessAccount>

    /** The newest case-insensitive match from [findByPlatformAndUsernameAll], unlocked, or `null`. */
    fun findByPlatformAndUsernameIgnoreCase(
        platform: String,
        username: String,
    ): ChessAccount? = findByPlatformAndUsernameAll(platform, username).firstOrNull()

    /** The case-insensitive [platform]/[username] match under a pessimistic write lock, or `null` if none exists. */
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query(
        "SELECT ca FROM ChessAccount ca " +
            "WHERE LOWER(ca.platform) = LOWER(:platform) " +
            "AND LOWER(ca.username) = LOWER(:username)",
    )
    fun findByPlatformAndUsernameForUpdate(
        @Param("platform") platform: String,
        @Param("username") username: String,
    ): ChessAccount?

    /** Account [id] under a pessimistic write lock, or `null` if absent. */
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query(
        "SELECT ca FROM ChessAccount ca WHERE ca.id = :id",
    )
    fun findByIdForUpdate(
        @Param("id") id: UUID,
    ): ChessAccount?

    /**
     * Accounts user [userId] is connected to, ordered by connection time (not account creation, despite the name)
     * and then account id; empty when the user has none.
     *
     * The schema allows one connection per user, so the list has at most one element.
     */
    @Query(
        "SELECT c.chessAccount FROM AccountConnection c WHERE c.appUser.id = :userId " +
            "ORDER BY c.connectedAt ASC, c.chessAccount.id ASC",
    )
    fun findAllByUserIdOrderByCreatedAtAsc(
        @Param("userId") userId: UUID,
    ): List<ChessAccount>
}
