package com.chessprobe.controller

import com.chessprobe.domain.GamePhase
import com.chessprobe.domain.Platform
import com.chessprobe.domain.PlayerColor
import com.chessprobe.domain.TimeControl
import com.chessprobe.dto.PositionOccurrencesResponse
import com.chessprobe.dto.WeaknessResponse
import com.chessprobe.service.AccountOwnershipService
import com.chessprobe.service.OccurrenceFilter
import com.chessprobe.service.PositionOccurrenceService
import com.chessprobe.service.WeaknessCalculationService
import com.chessprobe.service.auth.AuthenticatedPrincipal
import com.chessprobe.web.OptionalAuthenticatedPrincipal
import com.chessprobe.web.SessionAuthenticationFilter
import io.swagger.v3.oas.annotations.Parameter
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.http.ResponseEntity
import org.springframework.web.bind.annotation.GetMapping
import org.springframework.web.bind.annotation.PathVariable
import org.springframework.web.bind.annotation.RequestAttribute
import org.springframework.web.bind.annotation.RequestHeader
import org.springframework.web.bind.annotation.RequestMapping
import org.springframework.web.bind.annotation.RequestParam
import org.springframework.web.bind.annotation.RestController

/** Lists an account's recurring mistake positions and the times it reached each. */
@RestController
@RequestMapping("/api")
class WeaknessController(
    private val weaknessCalculationService: WeaknessCalculationService,
) {
    @Autowired(required = false)
    private var accountOwnershipService: AccountOwnershipService? = null

    // Field-injected like the above, so controller slice tests need not provide it.
    @Autowired(required = false)
    private var positionOccurrenceService: PositionOccurrenceService? = null

    /**
     * Returns one page of positions where the player, as [playerColor], reached the position at least 5
     * times and lost [minEvalLoss] pawns or more (default `DEFAULT_MIN_EVAL_LOSS`) at least
     * [minMistakeCount] times (raised to 1 if lower). Highest average loss first, then most often reached, position
     * id and colour, for guests and signed-in callers alike.
     *
     * With [phase] or [timeControl] (`DAILY` is rejected), the minimums, every statistic and the order cover only the
     * occurrences matching all that are given.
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
        @RequestParam(required = false) phase: GamePhase?,
        @RequestParam(required = false) timeControl: TimeControl?,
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
                filter = OccurrenceFilter(phase, timeControl),
            )

        val pageSize = maxOf(1, size)
        val pageIndex = maxOf(0, page)
        val pagedWeaknesses =
            weaknesses
                .drop(pageIndex * pageSize)
                .take(pageSize)

        return ResponseEntity.ok(pagedWeaknesses)
    }

    /**
     * Returns one page of every time the account reached [positionId] as [playerColor], good moves included, newest
     * played date first and undated games last. [phase] and [timeControl] narrow it exactly as they narrow the
     * weakness list.
     *
     * The account is selected as for the weakness list, with the same errors. 400 for `BOTH`, a negative [page] or
     * a [size] outside 1..100. An unknown or never-reached position gives an empty page. A guest's `gameAnalysed` is
     * true only with the account's analysis access token.
     */
    @GetMapping("/positions/{positionId}/occurrences")
    fun getOccurrences(
        @PathVariable positionId: java.util.UUID,
        @RequestParam playerColor: PlayerColor,
        @RequestParam(required = false) platform: Platform?,
        @RequestParam(required = false) username: String?,
        @RequestParam(required = false) accountId: java.util.UUID?,
        @RequestParam(required = false) phase: GamePhase?,
        @RequestParam(required = false) timeControl: TimeControl?,
        @RequestParam(defaultValue = "0") page: Int,
        @RequestParam(defaultValue = "50") size: Int,
        @RequestHeader(name = "X-Analysis-Token", required = false) accessToken: String?,
        @OptionalAuthenticatedPrincipal
        @RequestAttribute(name = SessionAuthenticationFilter.PRINCIPAL_ATTRIBUTE, required = false)
        principal: AuthenticatedPrincipal?,
    ): ResponseEntity<PositionOccurrencesResponse> =
        ResponseEntity.ok(
            requireNotNull(positionOccurrenceService).listOccurrences(
                positionId = positionId,
                playerColor = playerColor,
                platform = platform ?: Platform.CHESS_COM,
                username = username.orEmpty(),
                accountId = accountId,
                principal = principal,
                filter = OccurrenceFilter(phase, timeControl),
                page = page,
                size = size,
                guestToken = accessToken,
            ),
        )
}
