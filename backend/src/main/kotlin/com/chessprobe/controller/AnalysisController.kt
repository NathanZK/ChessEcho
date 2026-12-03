package com.chessprobe.controller

import com.chessprobe.domain.Platform
import com.chessprobe.dto.AccountAnalysisResponse
import com.chessprobe.dto.AccountAnalysisStartRequest
import com.chessprobe.service.AccountAnalysisService
import com.chessprobe.service.AccountOwnershipService
import com.chessprobe.service.auth.AuthenticatedPrincipal
import com.chessprobe.service.resolveSelectedAccount
import com.chessprobe.web.OptionalAuthenticatedPrincipal
import com.chessprobe.web.SessionAuthenticationFilter
import org.springframework.http.HttpStatus
import org.springframework.http.ResponseEntity
import org.springframework.web.bind.annotation.GetMapping
import org.springframework.web.bind.annotation.PostMapping
import org.springframework.web.bind.annotation.RequestAttribute
import org.springframework.web.bind.annotation.RequestBody
import org.springframework.web.bind.annotation.RequestHeader
import org.springframework.web.bind.annotation.RequestMapping
import org.springframework.web.bind.annotation.RequestParam
import org.springframework.web.bind.annotation.RestController
import java.util.UUID

/**
 * Account-wide engine analysis (#897). Signed-in callers select by an `accountId` they are connected to (403
 * otherwise, 404 if unknown); guests by Chess.com `username` (401 with an `accountId`, 404 if unknown).
 */
@RestController
@RequestMapping("/api/analysis")
class AnalysisController(
    private val accountAnalysisService: AccountAnalysisService,
    private val accountOwnershipService: AccountOwnershipService,
) {
    /**
     * The account's analysis state and progress. A guest without the access token gets 401 when a guest started the
     * account's last analysis, and otherwise the state without anything of that run.
     */
    @GetMapping("/status")
    fun status(
        @RequestParam(required = false) accountId: UUID?,
        @RequestParam(required = false) username: String?,
        @RequestParam(required = false) platform: Platform?,
        @RequestHeader(name = "X-Analysis-Token", required = false) accessToken: String?,
        @OptionalAuthenticatedPrincipal
        @RequestAttribute(name = SessionAuthenticationFilter.PRINCIPAL_ATTRIBUTE, required = false)
        principal: AuthenticatedPrincipal?,
    ): AccountAnalysisResponse {
        val account =
            accountOwnershipService.resolveSelectedAccount(accountId, username, principal, platform ?: Platform.CHESS_COM)
        return accountAnalysisService.status(account.id, principal == null, accessToken)
    }

    /**
     * Starts or joins analysis of the account's eligible unanalysed positions: 202 with `RUNNING`, or 200 with the
     * current state when there is nothing to analyse. A guest's response carries the access token; a guest without it
     * gets 409 `ANALYSIS_ALREADY_RUNNING` while a job runs. Requires the CSRF header.
     */
    @PostMapping("/start")
    fun start(
        @RequestBody request: AccountAnalysisStartRequest,
        @RequestHeader(name = "X-Analysis-Token", required = false) accessToken: String?,
        @OptionalAuthenticatedPrincipal
        @RequestAttribute(name = SessionAuthenticationFilter.PRINCIPAL_ATTRIBUTE, required = false)
        principal: AuthenticatedPrincipal?,
    ): ResponseEntity<AccountAnalysisResponse> {
        val account =
            accountOwnershipService.resolveSelectedAccount(
                request.accountId,
                request.username,
                principal,
                request.platform ?: Platform.CHESS_COM,
            )
        val result = accountAnalysisService.start(account.id, principal == null, accessToken)
        val status = if (result.accepted) HttpStatus.ACCEPTED else HttpStatus.OK
        return ResponseEntity.status(status).body(result.response)
    }
}
