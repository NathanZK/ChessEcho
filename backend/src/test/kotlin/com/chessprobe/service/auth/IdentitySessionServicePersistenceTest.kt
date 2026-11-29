package com.chessprobe.service.auth

import com.chessprobe.config.SessionCookieProperties
import com.chessprobe.repository.AuthSessionRepository
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNotEquals
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.boot.test.autoconfigure.orm.jpa.DataJpaTest
import org.springframework.boot.test.context.TestConfiguration
import org.springframework.context.annotation.Bean
import org.springframework.context.annotation.Import
import org.springframework.test.context.ActiveProfiles
import java.security.MessageDigest

/**
 * Issue #113 (AC3, #79 D2) — end-to-end identity/session persistence against H2.
 * Proves that only the token hash is stored, that a live secret resolves, and
 * that a revoked secret no longer resolves.
 *
 * Written test-first: it wires the planned IdentitySessionService into a
 * @DataJpaTest slice and is expected to be red until production exists.
 */
@DataJpaTest
@ActiveProfiles("test")
@Import(IdentitySessionServicePersistenceTest.TestBeans::class, IdentitySessionService::class)
class IdentitySessionServicePersistenceTest {
    @TestConfiguration
    class TestBeans {
        @Bean
        fun sessionCookieProperties(): SessionCookieProperties = SessionCookieProperties()
    }

    @Autowired
    private lateinit var service: IdentitySessionService

    @Autowired
    private lateinit var authSessionRepository: AuthSessionRepository

    private val devClaims = VerifiedIdentityClaims(issuer = "dev-local", subject = "local-dev")

    private fun sha256Hex(value: String): String =
        MessageDigest
            .getInstance("SHA-256")
            .digest(value.toByteArray(Charsets.UTF_8))
            .joinToString("") { "%02x".format(it) }

    @Test
    fun `establishSession stores only the hash and resolves the live secret`() {
        val established = service.establishSession(devClaims, devPrincipal = true)

        val stored = authSessionRepository.findByTokenHash(sha256Hex(established.rawSecret))
        assertNotNull(stored)
        assertNotEquals(established.rawSecret, stored!!.tokenHash)

        val principal = service.resolveSession(established.rawSecret)
        assertNotNull(principal)
        assertEquals(established.principal.appUserId, principal!!.appUserId)
    }

    @Test
    fun `revokeSession blocks subsequent resolution`() {
        val established = service.establishSession(devClaims, devPrincipal = true)

        service.revokeSession(established.rawSecret)

        assertNull(service.resolveSession(established.rawSecret))
    }
}
