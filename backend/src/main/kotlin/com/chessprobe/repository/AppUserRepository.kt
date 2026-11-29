package com.chessprobe.repository

import com.chessprobe.domain.AppUser
import jakarta.persistence.LockModeType
import org.springframework.data.jpa.repository.JpaRepository
import org.springframework.data.jpa.repository.Lock
import org.springframework.data.jpa.repository.Query
import org.springframework.data.repository.query.Param
import java.util.UUID

/** Persistence for [AppUser]s, looked up by id or canonical email. */
interface AppUserRepository : JpaRepository<AppUser, UUID> {
    /**
     * The user [id] under a pessimistic write lock, or `null` if absent.
     *
     * Must run inside a transaction; serializes concurrent changes for the same user until it commits.
     */
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("SELECT u FROM AppUser u WHERE u.id = :id")
    fun findByIdForUpdate(
        @Param("id") id: UUID,
    ): AppUser?

    /**
     * The user whose stored email equals [email] exactly, or `null`.
     *
     * The match is case-sensitive, so callers pass the canonical form (`CanonicalEmail.normalize`) that
     * registration stores.
     */
    fun findByEmail(email: String): AppUser?
}
