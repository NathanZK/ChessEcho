package com.chessprobe.controller

import com.chessprobe.dto.AccountAssociationRequest
import com.chessprobe.dto.ChessAccountResponse
import com.chessprobe.service.AccountOwnershipService
import com.chessprobe.service.auth.AuthenticatedPrincipal
import com.chessprobe.service.auth.UnauthenticatedException
import com.chessprobe.web.SessionAuthenticationFilter
import jakarta.validation.Valid
import org.springframework.http.HttpStatus
import org.springframework.http.ResponseEntity
import org.springframework.web.bind.annotation.DeleteMapping
import org.springframework.web.bind.annotation.GetMapping
import org.springframework.web.bind.annotation.PathVariable
import org.springframework.web.bind.annotation.PostMapping
import org.springframework.web.bind.annotation.RequestAttribute
import org.springframework.web.bind.annotation.RequestBody
import org.springframework.web.bind.annotation.RequestMapping
import org.springframework.web.bind.annotation.RestController

/**
 * Manages the signed-in user's connection to a chess-platform account. Every endpoint requires a session
 * principal (401 `UNAUTHENTICATED` otherwise); `POST` and `DELETE` also require the CSRF header (403).
 */
@RestController
@RequestMapping("/api/accounts")
class AccountController(
    private val accountOwnershipService: AccountOwnershipService,
) {
    /** Returns the chess accounts the user is connected to, oldest connection first. */
    @GetMapping
    fun listAccounts(
        @RequestAttribute(name = SessionAuthenticationFilter.PRINCIPAL_ATTRIBUTE, required = false)
        principal: AuthenticatedPrincipal?,
    ): List<ChessAccountResponse> = accountOwnershipService.listOwnedAccounts(principal ?: throw UnauthenticatedException())

    /**
     * Connects the user to the account named in [request], creating the shared account row if needed.
     *
     * Returns 201 when the account row was created and 200 when it already existed (including re-connecting
     * the account the user already has). 409 `ACCOUNT_CONNECTION_LIMIT_REACHED` if a different account is
     * connected; 400 for an unsupported platform or invalid username.
     */
    @PostMapping
    fun associate(
        @RequestAttribute(name = SessionAuthenticationFilter.PRINCIPAL_ATTRIBUTE, required = false)
        principal: AuthenticatedPrincipal?,
        @Valid @RequestBody request: AccountAssociationRequest,
    ): ResponseEntity<ChessAccountResponse> {
        val result = accountOwnershipService.associate(principal ?: throw UnauthenticatedException(), request)
        return ResponseEntity
            .status(if (result.created) HttpStatus.CREATED else HttpStatus.OK)
            .body(result.account)
    }

    /**
     * Removes the user's connection to [accountId] and returns 204; the account and its imported data are
     * kept. 404 `ACCOUNT_NOT_FOUND` if the user is not connected to it.
     */
    @DeleteMapping("/{accountId}/connection")
    fun disconnect(
        @PathVariable accountId: java.util.UUID,
        @RequestAttribute(name = SessionAuthenticationFilter.PRINCIPAL_ATTRIBUTE, required = false)
        principal: AuthenticatedPrincipal?,
    ): ResponseEntity<Unit> {
        accountOwnershipService.disconnect(accountId, principal ?: throw UnauthenticatedException())
        return ResponseEntity.status(HttpStatus.NO_CONTENT).build()
    }
}
