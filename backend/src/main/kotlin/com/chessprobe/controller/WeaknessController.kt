package com.chessprobe.controller

import com.chessprobe.domain.Platform
import com.chessprobe.domain.PlayerColor
import com.chessprobe.dto.WeaknessResponse
import com.chessprobe.service.AccountOwnershipService
import com.chessprobe.service.WeaknessCalculationService
import com.chessprobe.service.auth.AuthenticatedPrincipal
import com.chessprobe.web.OptionalAuthenticatedPrincipal
import com.chessprobe.web.SessionAuthenticationFilter
import io.swagger.v3.oas.annotations.Parameter
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.http.ResponseEntity
import org.springframework.web.bind.annotation.GetMapping
import org.springframework.web.bind.annotation.RequestAttribute
import org.springframework.web.bind.annotation.RequestMapping
import org.springframework.web.bind.annotation.RequestParam
import org.springframework.web.bind.annotation.RestController

/** Lists an account's recurring mistake positions. */
@RestController
@RequestMapping("/api")
class WeaknessController(
    private val weaknessCalculationService: WeaknessCalculationService,
) {
    @Autowired(required = false)
    private var accountOwnershipService: AccountOwnershipService? = null

    /**
     * Returns one page of positions where the player, as [playerColor], reached the position at least 5
     * times and lost [minEvalLoss] pawns or more (default `DEFAULT_MIN_EVAL_LOSS`) at least
     * [minMistakeCount] times (raised to 1 if lower). Signed-in callers get the list ordered by their puzzle
     * schedule; guests by recommendation priority.
     *
     * With [accountId] any signed-in user may read any existing account (401 for guests, 404 if unknown).
     * Otherwise the account is looked up by [username] on [platform] (default `CHESS_COM`), which is
     * guest-only: a signed-in caller gets 400 `ACCOUNT_SELECTION_REQUIRED`. Paging is applied in memory;
     * [page] below 0 and [size] below 1 are raised to 0 and 1. 400 for a negative [minEvalLoss].
     */
    @GetMapping("/positions/weaknesses")
    fun getWeaknesses(
        @RequestParam(required = false) platform: Platform?,
        @RequestParam(required = false) username: String?,
        @RequestParam(required = false) accountId: java.util.UUID?,
        @RequestParam playerColor: PlayerColor,
        @Parameter(
            description =
                "Minimum engine evaluation loss, in pawns, required for a move to be classified as a mistake. " +
                    "A lower value means a stricter definition of a mistake.",
            example = "0.8",
        )
        @RequestParam(required = false) minEvalLoss: Double?,
        @RequestParam(defaultValue = "3") minMistakeCount: Int,
        @RequestParam(defaultValue = "0") page: Int,
        @RequestParam(defaultValue = "20") size: Int,
        @OptionalAuthenticatedPrincipal
        @RequestAttribute(name = SessionAuthenticationFilter.PRINCIPAL_ATTRIBUTE, required = false)
        principal: AuthenticatedPrincipal?,
    ): ResponseEntity<List<WeaknessResponse>> {
        val threshold = minEvalLoss ?: WeaknessCalculationService.DEFAULT_MIN_EVAL_LOSS
        if (threshold < 0.0) {
            throw IllegalArgumentException("minEvalLoss must be non-negative")
        }

        val weaknesses =
            weaknessCalculationService.getWeaknesses(
                platform = platform ?: Platform.CHESS_COM,
                username = username.orEmpty(),
                playerColor = playerColor,
                minEvalLoss = threshold,
                minMistakeCount = maxOf(1, minMistakeCount),
                principal = principal.takeIf { accountOwnershipService != null },
                accountId = accountId,
            )

        val pageSize = maxOf(1, size)
        val pageIndex = maxOf(0, page)
        val pagedWeaknesses =
            weaknesses
                .drop(pageIndex * pageSize)
                .take(pageSize)

        return ResponseEntity.ok(pagedWeaknesses)
    }
}
