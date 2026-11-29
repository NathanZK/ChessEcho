package com.chessprobe.repository

import com.chessprobe.domain.AuthSession
import org.springframework.data.jpa.repository.JpaRepository
import org.springframework.data.jpa.repository.Modifying
import java.time.Instant
import java.util.UUID

/** Persistence for login sessions, looked up by the hash of the session token (the raw token is never stored). */
interface AuthSessionRepository : JpaRepository<AuthSession, UUID> {
    /**
     * The session whose token hash equals [tokenHash], or `null`.
     *
     * Revoked and expired sessions are returned too; callers check validity.
     */
    fun findByTokenHash(tokenHash: String): AuthSession?

    /** Deletes every revoked session and every session whose absolute expiry is before [cutoff]; returns the count. */
    @Modifying
    fun deleteByRevokedAtIsNotNullOrAbsoluteExpiresAtBefore(cutoff: Instant): Long
}
