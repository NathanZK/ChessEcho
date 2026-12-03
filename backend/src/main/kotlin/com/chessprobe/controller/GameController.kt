package com.chessprobe.controller

import com.chessprobe.domain.Platform
import com.chessprobe.dto.GameDto
import com.chessprobe.service.AccountOwnershipService
import com.chessprobe.service.GameService
import com.chessprobe.service.auth.AuthenticatedPrincipal
import com.chessprobe.web.OptionalAuthenticatedPrincipal
import com.chessprobe.web.SessionAuthenticationFilter
import org.springdoc.core.annotations.ParameterObject
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.data.domain.Page
import org.springframework.data.domain.Pageable
import org.springframework.data.web.PageableDefault
import org.springframework.web.bind.annotation.GetMapping
import org.springframework.web.bind.annotation.RequestAttribute
import org.springframework.web.bind.annotation.RequestHeader
import org.springframework.web.bind.annotation.RequestMapping
import org.springframework.web.bind.annotation.RequestParam
import org.springframework.web.bind.annotation.RestController

/**
 * `GET /api/games`: pages an account's imported games by account id (signed-in callers, shared data) or by
 * username (guests only). Ownership rules live in [GameService] and [AccountOwnershipService].
 */
@RestController
@RequestMapping("/api/games")
class GameController(
    private val gameService: GameService,
) {
    @Autowired(required = false)
    private var accountOwnershipService: AccountOwnershipService? = null

    /**
     * Lists an account's imported games, newest first, paged by [pageable] (50 a page by default). A guest sees a
     * game's analysis status and counts only with the account's access token.
     *
     * When [accountId] is given it takes precedence: any signed-in user may read any existing account (games
     * are shared data), guests get 401, and an unknown id gives 404. Otherwise the account is looked up by
     * [username] on [platform] (defaults: empty username, `CHESS_COM`), which is guest-only: a signed-in
     * caller gets 400 `ACCOUNT_SELECTION_REQUIRED`, and an unknown account gives 404.
     */
    @GetMapping
    fun getGames(
        @RequestParam(required = false) username: String?,
        @RequestParam(required = false) platform: Platform?,
        @RequestParam(required = false) accountId: java.util.UUID?,
        @PageableDefault(size = DEFAULT_PAGE_SIZE) @ParameterObject pageable: Pageable,
        @RequestHeader(name = "X-Analysis-Token", required = false) accessToken: String?,
        @OptionalAuthenticatedPrincipal
        @RequestAttribute(name = SessionAuthenticationFilter.PRINCIPAL_ATTRIBUTE, required = false)
        principal: AuthenticatedPrincipal?,
    ): Page<GameDto> =
        if (accountId != null) {
            gameService.getGames(accountId, pageable, principal)
        } else if (accountOwnershipService == null) {
            gameService.getGames(username ?: "", platform ?: Platform.CHESS_COM, pageable)
        } else {
            gameService.getGames(username ?: "", platform ?: Platform.CHESS_COM, pageable, principal, accessToken)
        }

    private companion object {
        const val DEFAULT_PAGE_SIZE = 50
    }
}
