package com.chessprobe.controller

import com.chessprobe.domain.ChessAccount
import com.chessprobe.domain.Platform
import com.chessprobe.dto.PreparationProgressResponse
import com.chessprobe.service.AccountOwnershipService
import com.chessprobe.service.AccountSelectionRequiredException
import com.chessprobe.service.auth.AuthenticatedPrincipal
import com.chessprobe.service.auth.UnauthenticatedException
import com.chessprobe.service.similarity.SimilarityPreparationService
import com.chessprobe.web.OptionalAuthenticatedPrincipal
import com.chessprobe.web.SessionAuthenticationFilter
import org.springframework.web.bind.annotation.GetMapping
import org.springframework.web.bind.annotation.RequestAttribute
import org.springframework.web.bind.annotation.RequestMapping
import org.springframework.web.bind.annotation.RequestParam
import org.springframework.web.bind.annotation.RestController
import java.util.UUID

/** Reports how far an account's stored dynamic continuations (the data dynamic similarity reads) have been prepared. */
@RestController
@RequestMapping("/api/similarity/preparation")
class PreparationController(
    private val preparationService: SimilarityPreparationService,
    private val accountOwnershipService: AccountOwnershipService,
) {
    /**
     * Preparation progress of one account's positions; read-only, never starts any work.
     *
     * Signed-in callers pass an [accountId] they are connected to (403 otherwise, 404 if unknown; passing [username]
     * gives 400 `ACCOUNT_SELECTION_REQUIRED`). Guests pass [username] (with [platform], default `CHESS_COM`) instead
     * (401 with [accountId], 404 if unknown). 400 `VALIDATION_ERROR` when neither selector is given or [platform] is not
     * a known platform.
     */
    @GetMapping
    fun getPreparation(
        @RequestParam(required = false) accountId: UUID?,
        @RequestParam(required = false) username: String?,
        @RequestParam(defaultValue = "CHESS_COM") platform: Platform,
        @OptionalAuthenticatedPrincipal
        @RequestAttribute(name = SessionAuthenticationFilter.PRINCIPAL_ATTRIBUTE, required = false)
        principal: AuthenticatedPrincipal?,
    ): PreparationProgressResponse {
        val progress = preparationService.progress(resolveAccount(accountId, username, platform, principal).id)
        return PreparationProgressResponse(progress.state.name, progress.preparedPositions, progress.totalPositions)
    }

    private fun resolveAccount(
        accountId: UUID?,
        username: String?,
        platform: Platform,
        principal: AuthenticatedPrincipal?,
    ): ChessAccount =
        if (principal != null) {
            if (!username.isNullOrBlank()) {
                throw AccountSelectionRequiredException("An accountId is required for authenticated private data")
            }
            if (accountId == null) throw IllegalArgumentException("Either accountId or username must be provided")
            accountOwnershipService.resolvePrivateRead(accountId, principal)
        } else {
            if (accountId != null) throw UnauthenticatedException("Authentication required to access account by accountId")
            if (username.isNullOrBlank()) throw IllegalArgumentException("Either accountId or username must be provided")
            accountOwnershipService.resolvePrivateRead(platform, username, null)
        }
}
