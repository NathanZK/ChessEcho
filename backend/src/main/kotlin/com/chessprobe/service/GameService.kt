package com.chessprobe.service

import com.chessprobe.domain.Game
import com.chessprobe.domain.Platform
import com.chessprobe.dto.GameDto
import com.chessprobe.repository.ChessAccountRepository
import com.chessprobe.repository.GameRepository
import com.chessprobe.service.auth.AuthenticatedPrincipal
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.data.domain.Page
import org.springframework.data.domain.Pageable
import org.springframework.stereotype.Service
import org.springframework.transaction.annotation.Transactional
import org.springframework.web.context.request.RequestContextHolder
import java.util.UUID

/**
 * Pages an account's imported games, newest first, applying [AccountOwnershipService] access rules.
 *
 * The ownership service is optional (absent in some test slices). Without it the username lookups query
 * the account table directly (an unknown account yields an empty page) and the account-id lookup always
 * returns an empty page.
 */
@Service
class GameService(
    private val gameRepository: GameRepository,
    private val chessAccountRepository: ChessAccountRepository,
) {
    @Autowired(required = false)
    private var accountOwnershipService: AccountOwnershipService? = null

    /**
     * Guest lookup by [username] on [platform], taking the principal from the current HTTP request.
     *
     * Inside a request this follows [AccountOwnershipService.resolvePrivateRead]: an authenticated
     * caller gets [AccountSelectionRequiredException] and an unknown account [AccountNotFoundException].
     * Outside a request an unknown account yields an empty page.
     */
    @Transactional(readOnly = true)
    fun getGames(
        username: String,
        platform: Platform,
        pageable: Pageable,
    ): Page<GameDto> {
        val requestAttributes = RequestContextHolder.getRequestAttributes()
        val ownership = accountOwnershipService
        if (requestAttributes != null && ownership != null) {
            val principal =
                requestAttributes.getAttribute(
                    com.chessprobe.web.SessionAuthenticationFilter.PRINCIPAL_ATTRIBUTE,
                    org.springframework.web.context.request.RequestAttributes.SCOPE_REQUEST,
                ) as? AuthenticatedPrincipal
            val account = ownership.resolvePrivateRead(platform, username, principal)
            return gameRepository
                .findAllByChessAccountOrderByPlayedAtDesc(account, pageable)
                .map { it.toDto() }
        }

        val account =
            chessAccountRepository.findByPlatformAndUsernameIgnoreCase(platform.name, username)
                ?: return Page.empty()

        return gameRepository
            .findAllByChessAccountOrderByPlayedAtDesc(account, pageable)
            .map { it.toDto() }
    }

    /**
     * Games of [accountId], readable by any authenticated principal (shared data, see
     * [AccountOwnershipService.resolveSharedAccount]).
     *
     * Throws [AccountNotFoundException] for an unknown account and `UnauthenticatedException` for a guest.
     */
    @Transactional(readOnly = true)
    fun getGames(
        accountId: UUID,
        pageable: Pageable,
        principal: AuthenticatedPrincipal?,
    ): Page<GameDto> {
        val account =
            accountOwnershipService?.resolveSharedAccount(accountId, principal)
                ?: return Page.empty()
        return gameRepository
            .findAllByChessAccountOrderByPlayedAtDesc(account, pageable)
            .map { it.toDto() }
    }

    /**
     * Guest lookup by [username] on [platform] with an explicit [principal]; same rules as
     * [AccountOwnershipService.resolvePrivateRead] (authenticated callers must use an account id).
     */
    @Transactional(readOnly = true)
    fun getGames(
        username: String,
        platform: Platform,
        pageable: Pageable,
        principal: AuthenticatedPrincipal?,
    ): Page<GameDto> {
        val account =
            accountOwnershipService?.resolvePrivateRead(platform, username, principal)
                ?: chessAccountRepository.findByPlatformAndUsernameIgnoreCase(platform.name, username)
                ?: return Page.empty()
        return gameRepository
            .findAllByChessAccountOrderByPlayedAtDesc(account, pageable)
            .map { it.toDto() }
    }

    private fun Game.toDto(): GameDto =
        GameDto(
            id = this.id.toString(),
            platformGameId = this.platformGameId,
            timeControl = this.timeControl,
            playedAt = this.playedAt,
            result = this.result,
            whiteUsername = this.whiteUsername,
            blackUsername = this.blackUsername,
            pgn = this.pgn,
        )
}
