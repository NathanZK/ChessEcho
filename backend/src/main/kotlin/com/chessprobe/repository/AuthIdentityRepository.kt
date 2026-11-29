package com.chessprobe.repository

import com.chessprobe.domain.AuthIdentity
import org.springframework.data.jpa.repository.JpaRepository
import java.util.UUID

/** Persistence for external sign-in identities, looked up by issuer and subject. */
interface AuthIdentityRepository : JpaRepository<AuthIdentity, UUID> {
    /** The identity for the provider's [issuer] and [subject] pair (unique by schema), or `null` if never linked. */
    fun findByIssuerAndSubject(
        issuer: String,
        subject: String,
    ): AuthIdentity?
}
