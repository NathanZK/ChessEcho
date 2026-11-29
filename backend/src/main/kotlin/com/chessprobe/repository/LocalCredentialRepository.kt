package com.chessprobe.repository

import com.chessprobe.domain.LocalCredential
import org.springframework.data.jpa.repository.JpaRepository
import java.util.UUID

/** Persistence for users' [LocalCredential] password verifiers, looked up by user id. */
interface LocalCredentialRepository : JpaRepository<LocalCredential, UUID> {
    /** The password credential of user [userId] (at most one by schema), or `null` for users without one. */
    fun findByUserId(userId: UUID): LocalCredential?
}
