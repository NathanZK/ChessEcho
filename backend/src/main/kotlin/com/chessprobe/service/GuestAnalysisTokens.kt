package com.chessprobe.service

import com.chessprobe.domain.AccountAnalysis
import com.chessprobe.repository.AccountAnalysisRepository
import com.chessprobe.service.auth.SessionSecrets
import org.springframework.stereotype.Component
import java.security.MessageDigest
import java.util.UUID

/**
 * The guest access token of an account's analyses (#897, #889). An account has one token at a time and only its
 * SHA-256 is stored. A guest's only identity is a public username, so the token protects the job that is running:
 * while one is queued, only its holder can read or join.
 */
@Component
class GuestAnalysisTokens(
    private val accountAnalysisRepository: AccountAnalysisRepository,
) {
    /** Whether [token] is account [accountId]'s current token; false for a missing token or none issued. */
    fun matches(
        accountId: UUID,
        token: String?,
    ): Boolean {
        if (token.isNullOrBlank()) return false
        val expected = accountAnalysisRepository.findById(accountId).orElse(null)?.guestTokenHash ?: return false
        return MessageDigest.isEqual(expected.toByteArray(), SessionSecrets.sha256Hex(token).toByteArray())
    }

    /**
     * Admits a guest start: returns [presented] when it is the current token, otherwise issues a new token that
     * replaces the old one. Must run inside [AccountAnalysisQueue.locked], so no job starts in between.
     *
     * @throws AnalysisAlreadyRunningException when [busy] (the account has a job) and [presented] does not match.
     */
    fun admit(
        accountId: UUID,
        presented: String?,
        busy: Boolean,
    ): String {
        if (presented != null && matches(accountId, presented)) return presented
        if (busy) throw AnalysisAlreadyRunningException()
        val token = SessionSecrets.generateSecret()
        val record = accountAnalysisRepository.findById(accountId).orElseGet { AccountAnalysis(accountId) }
        record.guestTokenHash = SessionSecrets.sha256Hex(token)
        accountAnalysisRepository.save(record)
        return token
    }
}

/** A guest without the account's token tried to start analysis while one runs; 409 `ANALYSIS_ALREADY_RUNNING`. */
class AnalysisAlreadyRunningException : IllegalStateException("An analysis is already running for this account")
