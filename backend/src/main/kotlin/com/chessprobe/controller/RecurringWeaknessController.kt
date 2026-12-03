package com.chessprobe.controller

import com.chessprobe.domain.ChessAccount
import com.chessprobe.domain.Platform
import com.chessprobe.domain.clustering.ClusterType
import com.chessprobe.dto.ClusterFreshnessResponse
import com.chessprobe.dto.ClusterMemberPositionsResponse
import com.chessprobe.dto.RecurringDiscoveryJobResponse
import com.chessprobe.dto.RecurringDiscoveryRequest
import com.chessprobe.dto.RecurringWeaknessResponse
import com.chessprobe.service.AccountNotFoundException
import com.chessprobe.service.AccountOwnershipService
import com.chessprobe.service.AccountSelectionRequiredException
import com.chessprobe.service.auth.AuthenticatedPrincipal
import com.chessprobe.service.auth.UnauthenticatedException
import com.chessprobe.service.weakness.RecurringWeaknessDiscoveryService
import com.chessprobe.service.weakness.RecurringWeaknessQueryService
import com.chessprobe.web.OptionalAuthenticatedPrincipal
import com.chessprobe.web.SessionAuthenticationFilter
import org.springframework.http.HttpStatus
import org.springframework.http.ResponseEntity
import org.springframework.web.bind.annotation.GetMapping
import org.springframework.web.bind.annotation.PathVariable
import org.springframework.web.bind.annotation.PostMapping
import org.springframework.web.bind.annotation.RequestAttribute
import org.springframework.web.bind.annotation.RequestBody
import org.springframework.web.bind.annotation.RequestHeader
import org.springframework.web.bind.annotation.RequestMapping
import org.springframework.web.bind.annotation.RequestParam
import org.springframework.web.bind.annotation.RestController
import org.springframework.web.server.ResponseStatusException
import java.util.UUID

/**
 * Discovery of recurring weaknesses (clusters of similar positions where the player errs). Discovery runs as
 * an in-memory background job; guests control their job with the token returned at creation, sent in the
 * [GUEST_JOB_TOKEN_HEADER] header.
 */
@RestController
@RequestMapping("/api/weaknesses/recurring")
class RecurringWeaknessController(
    private val discoveryService: RecurringWeaknessDiscoveryService,
    private val queryService: RecurringWeaknessQueryService,
    private val accountOwnershipService: AccountOwnershipService,
) {
    /**
     * Starts a discovery job and returns 202 immediately with its state; a guest's response carries the job's
     * access token, which is not shown again. Requires the CSRF header.
     *
     * Signed-in callers select by an `accountId` they are connected to (403 otherwise, 404 if unknown; a
     * `username` gives 400 `ACCOUNT_SELECTION_REQUIRED`); guests select by Chess.com `username` (401 with an
     * `accountId`, 404 if unknown). 400 when neither is given.
     * 409 `DISCOVERY_JOB_CONFLICT` when the account already has a running job that this caller cannot
     * pre-empt (a signed-in user pre-empts a guest-started job).
     */
    @PostMapping("/discover")
    fun triggerDiscovery(
        @RequestBody request: RecurringDiscoveryRequest,
        @OptionalAuthenticatedPrincipal
        @RequestAttribute(name = SessionAuthenticationFilter.PRINCIPAL_ATTRIBUTE, required = false)
        principal: AuthenticatedPrincipal?,
    ): ResponseEntity<RecurringDiscoveryJobResponse> {
        val account = resolveAccount(request.accountId, request.username, principal)
        val job = discoveryService.triggerDiscovery(account, request, principal?.appUserId)
        return ResponseEntity.status(HttpStatus.ACCEPTED).body(job)
    }

    /**
     * Returns the job's state to a caller allowed to see it: the guest holding its token, the user who started
     * it, or, for guest-started jobs, a user connected to its account.
     *
     * 401 without a session or token (also for an unknown job, so ids cannot be probed); 403 for another
     * user's job; 404 for an unknown job when signed in.
     */
    @GetMapping("/jobs/{jobId}")
    fun getJobStatus(
        @PathVariable jobId: UUID,
        @RequestHeader(name = GUEST_JOB_TOKEN_HEADER, required = false) guestAccessToken: String?,
        @OptionalAuthenticatedPrincipal
        @RequestAttribute(name = SessionAuthenticationFilter.PRINCIPAL_ATTRIBUTE, required = false)
        principal: AuthenticatedPrincipal?,
    ): ResponseEntity<RecurringDiscoveryJobResponse> {
        requireCredentials(principal, guestAccessToken)
        return ResponseEntity.ok(
            discoveryService.getAuthorizedJob(jobId, principal?.appUserId, guestAccessToken, ownsAccount(principal)),
        )
    }

    /**
     * Cancels the job and returns its state; same access rules and errors as [getJobStatus]. Requires the CSRF
     * header. Cancelling a job that already finished changes nothing and returns its final state.
     */
    @PostMapping("/jobs/{jobId}/cancel")
    fun cancelJob(
        @PathVariable jobId: UUID,
        @RequestHeader(name = GUEST_JOB_TOKEN_HEADER, required = false) guestAccessToken: String?,
        @OptionalAuthenticatedPrincipal
        @RequestAttribute(name = SessionAuthenticationFilter.PRINCIPAL_ATTRIBUTE, required = false)
        principal: AuthenticatedPrincipal?,
    ): ResponseEntity<RecurringDiscoveryJobResponse> {
        requireCredentials(principal, guestAccessToken)
        return ResponseEntity.ok(
            discoveryService.cancelAuthorizedJob(jobId, principal?.appUserId, guestAccessToken, ownsAccount(principal)),
        )
    }

    /**
     * Lists the account's recurring weaknesses from its active cluster snapshots, both types ranked together by mean
     * mistake loss, optionally limited to [clusterType]. Empty when nothing has been built or no cluster qualifies.
     *
     * Signed-in callers select by an `accountId` they are connected to (403 otherwise, 404 if unknown; a
     * `username` gives 400 `ACCOUNT_SELECTION_REQUIRED`); guests select by Chess.com `username` (401 with an
     * `accountId`, 404 if unknown). 400 when neither is given.
     */
    @GetMapping
    fun getRecurringWeaknesses(
        @RequestParam(required = false) accountId: UUID?,
        @RequestParam(required = false) username: String?,
        @RequestParam(required = false) clusterType: ClusterType?,
        @OptionalAuthenticatedPrincipal
        @RequestAttribute(name = SessionAuthenticationFilter.PRINCIPAL_ATTRIBUTE, required = false)
        principal: AuthenticatedPrincipal?,
    ): ResponseEntity<List<RecurringWeaknessResponse>> {
        val account = resolveAccount(accountId, username, principal)
        return ResponseEntity.ok(queryService.getRecurringWeaknesses(account, clusterType))
    }

    /**
     * Which cluster types are built and how many analysed games are not yet in them; account selection and errors as
     * [getRecurringWeaknesses].
     */
    @GetMapping("/freshness")
    fun getFreshness(
        @RequestParam(required = false) accountId: UUID?,
        @RequestParam(required = false) username: String?,
        @OptionalAuthenticatedPrincipal
        @RequestAttribute(name = SessionAuthenticationFilter.PRINCIPAL_ATTRIBUTE, required = false)
        principal: AuthenticatedPrincipal?,
    ): ResponseEntity<ClusterFreshnessResponse> =
        ResponseEntity.ok(queryService.getFreshness(resolveAccount(accountId, username, principal)))

    /**
     * The account's running discovery job, or 204 when none is running or the caller may not see it: a guest needs the
     * job's token, a signed-in user must have started it or, for a guest job, be connected to the account. Account
     * selection and errors as [getRecurringWeaknesses].
     */
    @GetMapping("/jobs/active")
    fun getActiveJob(
        @RequestParam(required = false) accountId: UUID?,
        @RequestParam(required = false) username: String?,
        @RequestHeader(name = GUEST_JOB_TOKEN_HEADER, required = false) guestAccessToken: String?,
        @OptionalAuthenticatedPrincipal
        @RequestAttribute(name = SessionAuthenticationFilter.PRINCIPAL_ATTRIBUTE, required = false)
        principal: AuthenticatedPrincipal?,
    ): ResponseEntity<RecurringDiscoveryJobResponse> {
        val account = resolveAccount(accountId, username, principal)
        val job = discoveryService.findActiveJob(account.id, principal?.appUserId, guestAccessToken, ownsAccount(principal))
        return if (job == null) ResponseEntity.noContent().build() else ResponseEntity.ok(job)
    }

    /**
     * Pages through the cluster's member positions, each with every occurrence and its target and acceptable
     * moves; [playableOnly] skips positions with no engine best move.
     *
     * Requires a session (401) connected to the cluster's account (403); the account is [accountId] or, when
     * omitted, the cluster's own. 404 when the cluster is missing, belongs to another account, or the account
     * does not exist; 404 `CLUSTER_SUPERSEDED` when a rebuild replaced it. 400 for a negative [page] or [size] outside 1..100.
     */
    @GetMapping("/{clusterId}/positions")
    fun getClusterPositions(
        @PathVariable clusterId: UUID,
        @RequestParam(defaultValue = "0") page: Int,
        @RequestParam(defaultValue = "20") size: Int,
        @RequestParam(defaultValue = "false") playableOnly: Boolean,
        @RequestParam(required = false) accountId: UUID?,
        @OptionalAuthenticatedPrincipal
        @RequestAttribute(name = SessionAuthenticationFilter.PRINCIPAL_ATTRIBUTE, required = false)
        principal: AuthenticatedPrincipal?,
    ): ResponseEntity<ClusterMemberPositionsResponse> {
        if (principal == null) {
            throw UnauthenticatedException("Authentication required to access cluster member positions")
        }
        if (page < 0) {
            throw ResponseStatusException(HttpStatus.BAD_REQUEST, "page must be non-negative: $page")
        }
        if (size < 1 || size > 100) {
            throw ResponseStatusException(HttpStatus.BAD_REQUEST, "size must be between 1 and 100: $size")
        }

        val targetAccountId =
            accountId ?: queryService.getClusterAccountId(clusterId)
                ?: throw ResponseStatusException(HttpStatus.NOT_FOUND, "Cluster $clusterId not found")

        val account =
            try {
                accountOwnershipService.resolvePrivateRead(targetAccountId, principal)
            } catch (_: AccountNotFoundException) {
                throw ResponseStatusException(HttpStatus.NOT_FOUND, "Cluster $clusterId not found")
            }

        val response =
            queryService.getClusterPositions(
                clusterId = clusterId,
                account = account,
                page = page,
                size = size,
                playableOnly = playableOnly,
            )
        return ResponseEntity.ok(response)
    }

    private fun ownsAccount(principal: AuthenticatedPrincipal?): (UUID) -> Boolean =
        { accountId -> principal != null && accountOwnershipService.isConnected(principal, accountId) }

    /** Fails closed before any job lookup, so anonymous callers cannot probe job IDs (a missing job also yields 401 without a session). */
    private fun requireCredentials(
        principal: AuthenticatedPrincipal?,
        guestAccessToken: String?,
    ) {
        if (principal == null && guestAccessToken.isNullOrBlank()) {
            throw UnauthenticatedException("Authentication or a valid discovery job token is required")
        }
    }

    private fun resolveAccount(
        accountId: UUID?,
        username: String?,
        principal: AuthenticatedPrincipal?,
    ): ChessAccount =
        if (principal != null) {
            if (!username.isNullOrBlank()) {
                throw AccountSelectionRequiredException("An accountId is required for authenticated private data")
            }
            if (accountId == null) {
                throw IllegalArgumentException("Either accountId or username must be provided")
            }
            accountOwnershipService.resolvePrivateRead(accountId, principal)
        } else {
            if (accountId != null) {
                throw UnauthenticatedException("Authentication required to access account by accountId")
            }
            if (username.isNullOrBlank()) {
                throw IllegalArgumentException("Either accountId or username must be provided")
            }
            accountOwnershipService.resolvePrivateRead(Platform.CHESS_COM, username, null)
        }

    /** HTTP contract constants of the recurring-weakness endpoints that clients must reproduce exactly. */
    companion object {
        /** Request header carrying a guest's discovery-job access token. */
        const val GUEST_JOB_TOKEN_HEADER = "X-Discovery-Job-Token"
    }
}
