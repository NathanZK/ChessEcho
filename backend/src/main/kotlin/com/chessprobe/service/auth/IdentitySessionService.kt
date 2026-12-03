package com.chessprobe.service.auth

import com.chessprobe.config.SessionCookieProperties
import com.chessprobe.domain.AppUser
import com.chessprobe.domain.AuthIdentity
import com.chessprobe.domain.AuthSession
import com.chessprobe.repository.AppUserRepository
import com.chessprobe.repository.AuthIdentityRepository
import com.chessprobe.repository.AuthSessionRepository
import org.springframework.scheduling.annotation.Scheduled
import org.springframework.stereotype.Service
import org.springframework.transaction.annotation.Transactional
import java.time.Instant

/**
 * The provider-neutral identity/session core (#113 D1/D2).
 *
 * All mutating operations are transactional. Only the SHA-256 hash of an opaque
 * secret is ever persisted; the raw secret leaves this service exclusively for the
 * cookie writer.
 */
@Service
class IdentitySessionService(
    private val appUserRepository: AppUserRepository,
    private val authIdentityRepository: AuthIdentityRepository,
    private val authSessionRepository: AuthSessionRepository,
    private val properties: SessionCookieProperties,
) {
    /**
     * Issues a new session for the user behind [claims], creating the user and identity on first sight of the
     * issuer/subject pair and refreshing the stored email snapshot otherwise. Existing sessions are left
     * active. [devPrincipal] marks sessions created through the development sign-in.
     *
     * The returned raw secret is the only copy; only its SHA-256 hash is stored.
     */
    @Transactional
    fun establishSession(
        claims: VerifiedIdentityClaims,
        devPrincipal: Boolean,
    ): EstablishedSession {
        val identity = resolveOrProvisionIdentity(claims)
        return issueSession(identity.user, devPrincipal)
    }

    /**
     * Returns the principal for the session whose secret is [rawSecret], or `null` if it is unknown, revoked,
     * or past its idle or absolute expiry.
     *
     * Side effect: a valid session's idle expiry slides to now + idle timeout (capped at the absolute expiry)
     * and its last-seen time is updated.
     */
    @Transactional
    fun resolveSession(rawSecret: String): AuthenticatedPrincipal? {
        val hash = SessionSecrets.sha256Hex(rawSecret)
        val session = authSessionRepository.findByTokenHash(hash) ?: return null
        val now = Instant.now()
        if (session.revokedAt != null || !now.isBefore(session.idleExpiresAt) || !now.isBefore(session.absoluteExpiresAt)) {
            return null
        }
        // Slide the idle window, capped by the absolute expiry.
        val slidTo = now.plus(properties.session.idleTimeout)
        session.idleExpiresAt = if (slidTo.isBefore(session.absoluteExpiresAt)) slidTo else session.absoluteExpiresAt
        session.lastSeenAt = now
        authSessionRepository.save(session)
        return AuthenticatedPrincipal(appUserId = session.user.id, devPrincipal = session.devPrincipal)
    }

    /**
     * The canonical email of the session's own user: one read by primary key. `null` for a development
     * principal (it has no email, so nothing is read) or when the user has no email.
     */
    @Transactional(readOnly = true)
    fun emailOf(principal: AuthenticatedPrincipal): String? =
        if (principal.devPrincipal) null else appUserRepository.findById(principal.appUserId).orElse(null)?.email

    /** Marks the session for [rawSecret] revoked; a no-op for unknown or already revoked secrets. */
    @Transactional
    fun revokeSession(rawSecret: String) {
        val hash = SessionSecrets.sha256Hex(rawSecret)
        val session = authSessionRepository.findByTokenHash(hash) ?: return
        if (session.revokedAt == null) {
            session.revokedAt = Instant.now()
            authSessionRepository.save(session)
        }
    }

    /**
     * Deletes revoked sessions and sessions past their absolute expiry. Runs every
     * `chessprobe.auth.session.cleanup-interval-ms` (default one hour). Sessions that are only idle-expired
     * are kept until then but are already rejected by [resolveSession].
     */
    @Transactional
    @Scheduled(fixedDelayString = "\${chessprobe.auth.session.cleanup-interval-ms:3600000}")
    fun cleanupExpiredSessions() {
        authSessionRepository.deleteByRevokedAtIsNotNullOrAbsoluteExpiresAtBefore(Instant.now())
    }

    private fun resolveOrProvisionIdentity(claims: VerifiedIdentityClaims): AuthIdentity {
        val existing = authIdentityRepository.findByIssuerAndSubject(claims.issuer, claims.subject)
        if (existing != null) {
            existing.emailSnapshot = claims.emailSnapshot
            existing.emailVerified = claims.emailVerified
            existing.lastSeenAt = Instant.now()
            return authIdentityRepository.save(existing)
        }
        val user = appUserRepository.save(AppUser(email = claims.emailSnapshot))
        val identity =
            AuthIdentity(
                user = user,
                issuer = claims.issuer,
                subject = claims.subject,
                emailSnapshot = claims.emailSnapshot,
                emailVerified = claims.emailVerified,
            )
        return authIdentityRepository.save(identity)
    }

    private fun issueSession(
        user: AppUser,
        devPrincipal: Boolean,
    ): EstablishedSession {
        val now = Instant.now()
        val idleExpiresAt = now.plus(properties.session.idleTimeout)
        val absoluteExpiresAt = now.plus(properties.session.absoluteTimeout)
        val rawSecret = SessionSecrets.generateSecret()
        val session =
            AuthSession(
                tokenHash = SessionSecrets.sha256Hex(rawSecret),
                user = user,
                devPrincipal = devPrincipal,
                idleExpiresAt = idleExpiresAt,
                absoluteExpiresAt = absoluteExpiresAt,
            )
        authSessionRepository.save(session)
        return EstablishedSession(
            rawSecret = rawSecret,
            idleExpiresAt = idleExpiresAt,
            absoluteExpiresAt = absoluteExpiresAt,
            principal = AuthenticatedPrincipal(appUserId = user.id, devPrincipal = devPrincipal),
        )
    }
}
