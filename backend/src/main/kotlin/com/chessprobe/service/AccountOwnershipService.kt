package com.chessprobe.service

import com.chessprobe.config.CONFLICT_SAFE_DATABASES
import com.chessprobe.domain.AccountConnection
import com.chessprobe.domain.AsyncJob
import com.chessprobe.domain.ChessAccount
import com.chessprobe.domain.Platform
import com.chessprobe.dto.AccountAssociationRequest
import com.chessprobe.dto.ChessAccountResponse
import com.chessprobe.dto.ImportGamesRequest
import com.chessprobe.repository.AccountConnectionRepository
import com.chessprobe.repository.AppUserRepository
import com.chessprobe.repository.ChessAccountRepository
import com.chessprobe.service.auth.AuthenticatedPrincipal
import com.chessprobe.service.auth.UnauthenticatedException
import org.springframework.jdbc.core.ConnectionCallback
import org.springframework.jdbc.core.JdbcTemplate
import org.springframework.stereotype.Service
import org.springframework.transaction.PlatformTransactionManager
import org.springframework.transaction.annotation.Transactional
import org.springframework.transaction.support.TransactionTemplate
import java.util.Locale
import java.util.UUID

/**
 * The account a private account-wide request names: signed-in callers give an [accountId] they are connected to,
 * guests a [username] on [platform].
 *
 * Throws [AccountSelectionRequiredException] for a signed-in caller giving a username, [UnauthenticatedException] for
 * a guest giving an id, [IllegalArgumentException] when the needed one is missing, and what the matching
 * [AccountOwnershipService.resolvePrivateRead] throws.
 */
fun AccountOwnershipService.resolveSelectedAccount(
    accountId: UUID?,
    username: String?,
    principal: AuthenticatedPrincipal?,
    platform: Platform = Platform.CHESS_COM,
): ChessAccount =
    if (principal != null) {
        if (!username.isNullOrBlank()) {
            throw AccountSelectionRequiredException("An accountId is required for authenticated private data")
        }
        if (accountId == null) {
            throw IllegalArgumentException("Either accountId or username must be provided")
        }
        resolvePrivateRead(accountId, principal)
    } else {
        if (accountId != null) {
            throw UnauthenticatedException("Authentication required to access account by accountId")
        }
        if (username.isNullOrBlank()) {
            throw IllegalArgumentException("Either accountId or username must be provided")
        }
        resolvePrivateRead(platform, username, null)
    }

/**
 * The single authorization boundary for account-backed data. A provider
 * username is useful for guest lookup, but it is never an ownership credential.
 */
@Service
class AccountOwnershipService(
    private val chessAccountRepository: ChessAccountRepository,
    private val appUserRepository: AppUserRepository,
    private val connectionRepository: AccountConnectionRepository,
    private val jdbc: JdbcTemplate,
    private val chessComClient: ChessComClient,
    transactionManager: PlatformTransactionManager,
) {
    private val operationTransaction = TransactionTemplate(transactionManager)

    /** Returns the accounts connected to [principal], oldest connection first; empty when none. */
    @Transactional(readOnly = true)
    fun listOwnedAccounts(principal: AuthenticatedPrincipal): List<ChessAccountResponse> =
        chessAccountRepository
            .findAllByUserIdOrderByCreatedAtAsc(principal.appUserId)
            .map { it.toResponse() }

    /**
     * Connects [principal] to the shared chess account named by [request], creating that account row
     * if no user has referenced it yet.
     *
     * A user may hold one connection at a time: re-associating the already connected account is an
     * idempotent success with `created = false`, while any other account throws
     * [AccountConnectionLimitReachedException] (HTTP 409). Runs in a transaction (joining the caller's, if
     * any) with the user row locked. Throws [IllegalArgumentException] for a blank or unsupported platform or an invalid
     * username, and [AccountNotFoundException] if the principal's user row no longer exists.
     *
     * A name with no shared account yet is first confirmed with Chess.com (before the transaction, so no lock is held
     * during the call): [PlayerNotFoundException] when there is no such player, [ChessComUnavailableException] when
     * Chess.com cannot answer. Neither creates an account or a connection.
     */
    fun associate(
        principal: AuthenticatedPrincipal,
        request: AccountAssociationRequest,
    ): AssociationResult {
        val platform = normalizePlatform(request.platform)
        val username = normalizeUsername(request.username)
        // A user who already holds a connection is answered from it (idempotent or limit reached): no Chess.com call.
        if (!connectionRepository.existsByAppUserId(principal.appUserId)) confirmPlayerExists(platform, username)
        // Return expected conflicts outside the transaction callback, so a caller can
        // handle the limit without marking its surrounding transaction rollback-only.
        val result =
            operationTransaction.execute {
                val user =
                    appUserRepository.findByIdForUpdate(principal.appUserId)
                        ?: throw AccountNotFoundException("Account user not found")
                val connection = connectionRepository.findByAppUserId(user.id)
                if (connection != null) {
                    val account = connection.chessAccount
                    if (account.platform.equals(platform, ignoreCase = true) &&
                        account.username.equals(username, ignoreCase = true)
                    ) {
                        return@execute AssociationResult(account.toResponse(), created = false)
                    }
                    return@execute null
                }
                val (account, created) = findOrCreateShared(platform, username)
                connectionRepository.saveAndFlush(AccountConnection(appUser = user, chessAccount = account))
                AssociationResult(account.toResponse(), created)
            }
        return result ?: throw AccountConnectionLimitReachedException()
    }

    /**
     * Guarantees that [username] names a real player before a shared account is created for it. A name that already
     * has a shared account (matched case-insensitively) was confirmed when that account was created, so it costs no
     * Chess.com call. Must run outside any database transaction: it is a blocking HTTP call.
     *
     * Throws [IllegalArgumentException] for an unsupported platform or invalid username, [PlayerNotFoundException]
     * when Chess.com has no such player and [ChessComUnavailableException] when Chess.com cannot answer.
     */
    fun confirmPlayerExists(
        platform: String?,
        username: String,
    ) {
        val normalizedPlatform = normalizePlatform(platform)
        val normalizedUsername = normalizeUsername(username)
        if (chessAccountRepository.findByPlatformAndUsernameIgnoreCase(normalizedPlatform, normalizedUsername) != null) return
        if (!chessComClient.playerExists(normalizedUsername)) throw PlayerNotFoundException(normalizedUsername)
    }

    /**
     * Removes [principal]'s connection to [accountId]; the shared account and its data are kept.
     *
     * Throws [AccountNotFoundException] when the principal is not currently connected to that account.
     */
    @Transactional
    fun disconnect(
        accountId: UUID,
        principal: AuthenticatedPrincipal,
    ) {
        appUserRepository.findByIdForUpdate(principal.appUserId)
            ?: throw AccountNotFoundException("Account user not found")
        val connection = connectionRepository.findByAppUserId(principal.appUserId)
        if (connection == null || connection.chessAccount.id != accountId) {
            throw AccountNotFoundException("Account connection not found: $accountId")
        }
        connectionRepository.delete(connection)
        connectionRepository.flush()
    }

    /**
     * Resolves and authorizes an import request before any job is inserted.
     */
    @Transactional
    fun resolveImportAccount(
        request: ImportGamesRequest,
        principal: AuthenticatedPrincipal?,
    ): ChessAccount {
        if (request.isAuthenticatedForm()) {
            val accountId = request.accountId!!
            val account =
                chessAccountRepository
                    .findById(accountId)
                    .orElseThrow { AccountNotFoundException("Account not found: $accountId") }
            verifySnapshots(request, account)
            val resolvedPrincipal = principal ?: throw UnauthenticatedException()
            appUserRepository.findByIdForUpdate(resolvedPrincipal.appUserId)
                ?: throw AccountNotFoundException("Account user not found")
            requireOwner(resolvedPrincipal, account)
            return account
        }

        if (principal != null) {
            throw AccountSelectionRequiredException()
        }
        val platform = normalizePlatform(request.platform?.name)
        val username = normalizeUsername(request.username)
        return findOrCreateShared(platform, username).first
    }

    /**
     * Guest-only lookup of an existing account by [platform] and [username] (case-insensitive).
     *
     * Authenticated callers must select an account by id instead and get
     * [AccountSelectionRequiredException]. Throws [AccountNotFoundException] when no such account
     * exists and [IllegalArgumentException] for an invalid username. Never creates an account.
     */
    @Transactional(readOnly = true)
    fun resolvePrivateRead(
        platform: Platform,
        username: String,
        principal: AuthenticatedPrincipal?,
    ): ChessAccount {
        if (principal != null) throw AccountSelectionRequiredException()

        val account =
            chessAccountRepository.findByPlatformAndUsernameIgnoreCase(
                normalizePlatform(platform.name),
                normalizeUsername(username),
            ) ?: throw AccountNotFoundException("Chess account not found")

        return account
    }

    /**
     * Resolves [accountId] for a private read by its connected owner.
     *
     * Throws [AccountNotFoundException] when the account does not exist (checked first, so guests see
     * the same outcome), [UnauthenticatedException] for a guest, and [ForbiddenAccountException] when
     * [principal] is not connected to the account.
     */
    @Transactional(readOnly = true)
    fun resolvePrivateRead(
        accountId: UUID,
        principal: AuthenticatedPrincipal?,
    ): ChessAccount {
        val account =
            chessAccountRepository
                .findById(accountId)
                .orElseThrow { AccountNotFoundException("Account not found: $accountId") }
        if (principal == null) throw UnauthenticatedException()
        requireOwner(principal, account)
        return account
    }

    /**
     * Existence-only resolution for **shared** account-derived reads (#457, T5).
     *
     * Shared data — games, occurrences, position stats, engine analysis — is owned by the
     * `ChessAccount` row itself, so any authenticated principal may read it for any account that
     * exists. Current connections deliberately play no part here.
     *
     * Personal state is *not* covered by this resolver: callers must still scope
     * `PuzzleSchedulingEvent` reads by `app_user_id`.
     *
     * Unauthenticated callers are still rejected, and the lookup deliberately precedes that check so
     * the guest-visible outcome matches [resolvePrivateRead] exactly.
     */
    @Transactional(readOnly = true)
    fun resolveSharedAccount(
        accountId: UUID,
        principal: AuthenticatedPrincipal?,
    ): ChessAccount {
        val account =
            chessAccountRepository
                .findById(accountId)
                .orElseThrow { AccountNotFoundException("Account not found: $accountId") }
        if (principal == null) throw UnauthenticatedException()
        return account
    }

    /** Whether the principal currently has the account connected (no exception, for access rules). */
    @Transactional(readOnly = true)
    fun isConnected(
        principal: AuthenticatedPrincipal,
        accountId: UUID,
    ): Boolean = connectionRepository.existsByAppUserIdAndChessAccountId(principal.appUserId, accountId)

    /**
     * Returns [accountId] if [principal] is connected to it; throws [AccountNotFoundException] when it
     * does not exist and [ForbiddenAccountException] when it is not connected.
     */
    fun requireOwnedAccount(
        accountId: UUID,
        principal: AuthenticatedPrincipal,
    ): ChessAccount {
        val account =
            chessAccountRepository
                .findById(accountId)
                .orElseThrow { AccountNotFoundException("Account not found: $accountId") }
        requireOwner(principal, account)
        return account
    }

    /**
     * Returns [accountId] if [principal] is connected to it, for per-user progress reads.
     *
     * Unlike [requireOwnedAccount], a missing connection is reported as [AccountNotFoundException]
     * (HTTP 404) rather than [ForbiddenAccountException].
     */
    @Transactional(readOnly = true)
    fun requireConnectedAccountForProgress(
        accountId: UUID,
        principal: AuthenticatedPrincipal,
    ): ChessAccount {
        val account =
            chessAccountRepository
                .findById(accountId)
                .orElseThrow { AccountNotFoundException("Account not found: $accountId") }
        if (!connectionRepository.existsByAppUserIdAndChessAccountId(principal.appUserId, account.id)) {
            throw AccountNotFoundException("Account connection not found: $accountId")
        }
        return account
    }

    /**
     * Checks that [principal] may act on [job] (start analysis for it): guest jobs only by guests, user jobs only by
     * the user who started them.
     *
     * Throws [AccountNotFoundException] when the job has no resolved account,
     * [UnauthenticatedException] when a guest asks for a user's job, and [ForbiddenAccountException]
     * when an authenticated principal asks for a guest job or another user's job.
     */
    @Transactional(readOnly = true)
    fun authorizeJob(
        job: AsyncJob,
        principal: AuthenticatedPrincipal?,
    ) {
        val account = job.chessAccount ?: throw AccountNotFoundException("Import account is unresolved")
        if (principal == null) {
            if (job.appUser != null) throw UnauthenticatedException()
        } else if (job.appUser?.id != principal.appUserId) {
            throw ForbiddenAccountException()
        }
    }

    /**
     * Checks that [principal] may read the progress of [job]. Any guest may: a job id is an unguessable random UUID and
     * a job holds only counts, dates and a public username. A signed-in user may when they started the job or are
     * connected to its account, whoever started it, since an import is shared by everyone following the account.
     * Only reading is widened; [authorizeJob] still guards acting on a job.
     *
     * Throws [AccountNotFoundException] when the job has no resolved account and [ForbiddenAccountException] when a
     * signed-in principal neither started the job nor is connected to its account.
     */
    @Transactional(readOnly = true)
    fun authorizeJobRead(
        job: AsyncJob,
        principal: AuthenticatedPrincipal?,
    ) {
        val account = job.chessAccount ?: throw AccountNotFoundException("Import account is unresolved")
        if (principal != null && job.appUser?.id != principal.appUserId) {
            requireOwner(principal, account)
        }
    }

    /**
     * Trims and upper-cases [raw] to a [Platform] name.
     *
     * Throws [IllegalArgumentException] when it is null, blank or not a supported platform.
     */
    fun normalizePlatform(raw: String?): String {
        val normalized = raw?.trim()?.uppercase(Locale.ROOT)
        if (normalized.isNullOrBlank()) throw IllegalArgumentException("platform must not be blank")
        return try {
            Platform.valueOf(normalized).name
        } catch (_: IllegalArgumentException) {
            throw IllegalArgumentException("Unsupported platform: $raw")
        }
    }

    /**
     * Trims [raw] and validates it as a provider username (an ASCII letter or digit followed by up to
     * 254 letters, digits, `_`, `.` or `-`); case is preserved.
     *
     * Throws [IllegalArgumentException] when it is blank or contains other characters.
     */
    fun normalizeUsername(raw: String): String {
        val normalized = raw.trim()
        if (normalized.isBlank()) throw IllegalArgumentException("username must not be blank")
        if (!USERNAME_PATTERN.matches(normalized)) {
            throw IllegalArgumentException("username contains invalid characters")
        }
        return normalized
    }

    private fun findOrCreateShared(
        platform: String,
        username: String,
    ): Pair<ChessAccount, Boolean> {
        val existing = chessAccountRepository.findByPlatformAndUsernameIgnoreCase(platform, username)
        if (existing != null) return existing to false
        val inserted =
            jdbc.execute(
                ConnectionCallback { connection ->
                    // H2's PostgreSQL mode supports DO NOTHING, but not expression-index inference.
                    val conflictTarget =
                        if (connection.metaData.databaseProductName in CONFLICT_SAFE_DATABASES) {
                            " (lower(platform), lower(username))"
                        } else {
                            ""
                        }
                    connection
                        .prepareStatement(
                            "INSERT INTO chess_account (id, platform, username, created_at) VALUES (?, ?, ?, ?) " +
                                "ON CONFLICT$conflictTarget DO NOTHING",
                        ).use { statement ->
                            statement.setObject(1, UUID.randomUUID())
                            statement.setString(2, platform)
                            statement.setString(3, username)
                            // Bound, not CURRENT_TIMESTAMP: SQLite would store that keyword's value as text.
                            statement.setTimestamp(4, java.sql.Timestamp.from(java.time.Instant.now()))
                            statement.executeUpdate()
                        }
                },
            ) ?: throw IllegalStateException("Shared account insert returned no result")
        // A separate statement sees a concurrent winner after ON CONFLICT waits
        // for its commit under PostgreSQL's READ COMMITTED isolation.
        val account =
            chessAccountRepository.findByPlatformAndUsernameIgnoreCase(platform, username)
                ?: throw IllegalStateException("Shared account insert returned no account")
        return account to (inserted == 1)
    }

    private fun verifySnapshots(
        request: ImportGamesRequest,
        account: ChessAccount,
    ) {
        val suppliedPlatform = request.platform?.name?.let(::normalizePlatform)
        val suppliedUsername = request.normalizedUsername()
        if (suppliedPlatform != null && suppliedPlatform != account.platform) {
            throw AccountSelectionMismatchException()
        }
        if (suppliedUsername != null && !suppliedUsername.equals(account.username, ignoreCase = true)) {
            throw AccountSelectionMismatchException()
        }
    }

    private fun requireOwner(
        principal: AuthenticatedPrincipal,
        account: ChessAccount,
    ) {
        if (!connectionRepository.existsByAppUserIdAndChessAccountId(principal.appUserId, account.id)) {
            throw ForbiddenAccountException()
        }
    }

    private fun ChessAccount.toResponse(): ChessAccountResponse =
        ChessAccountResponse(
            id = id,
            platform = platform,
            username = username,
        )

    /** Holds the private username pattern: 1-255 chars of letters, digits, `_`, `.` or `-`, starting alphanumeric. */
    companion object {
        private val USERNAME_PATTERN = Regex("[A-Za-z0-9][A-Za-z0-9_.-]{0,254}")
    }
}

/**
 * Outcome of [AccountOwnershipService.associate].
 *
 * @property account the account the principal is now connected to.
 * @property created true when the shared chess account row was inserted by this call, false when it
 * already existed (including an idempotent re-association).
 */
data class AssociationResult(
    val account: ChessAccountResponse,
    val created: Boolean,
)

/** The account, the user's connection to it, or the user row is missing; mapped to HTTP 404 `ACCOUNT_NOT_FOUND`. */
class AccountNotFoundException(
    message: String = "Account not found",
) : RuntimeException(message)

/** The authenticated principal is not connected to the account or job; mapped to HTTP 403. */
class ForbiddenAccountException(
    message: String = "The authenticated principal does not own this account",
) : RuntimeException(message)

/** The user already has a different account connected (one connection per user); mapped to HTTP 409. */
class AccountConnectionLimitReachedException(
    message: String = "Disconnect the current account before connecting another account",
) : RuntimeException(message)

/**
 * An authenticated caller used a platform/username lookup where an `accountId` is required; mapped to
 * HTTP 400 `ACCOUNT_SELECTION_REQUIRED`.
 */
class AccountSelectionRequiredException(
    message: String = "An accountId is required for authenticated private data",
) : RuntimeException(message)

/**
 * The platform or username sent alongside an `accountId` does not match that account; mapped to HTTP
 * 400 `ACCOUNT_SELECTION_MISMATCH`.
 */
class AccountSelectionMismatchException(
    message: String = "The supplied account metadata does not match accountId",
) : RuntimeException(message)
