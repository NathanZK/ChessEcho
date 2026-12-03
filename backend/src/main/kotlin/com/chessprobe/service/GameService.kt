package com.chessprobe.service

import com.chessprobe.domain.ChessAccount
import com.chessprobe.domain.EvaluationLossSeverity
import com.chessprobe.domain.Game
import com.chessprobe.domain.Platform
import com.chessprobe.dto.GameAnalysisStatus
import com.chessprobe.dto.GameDto
import com.chessprobe.repository.ChessAccountRepository
import com.chessprobe.repository.GameRepository
import com.chessprobe.service.auth.AuthenticatedPrincipal
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.data.domain.Page
import org.springframework.data.domain.Pageable
import org.springframework.stereotype.Service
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
    private val queue: AccountAnalysisQueue,
    private val gameReviewReader: GameReviewReader,
    private val gameOutcomeNormalizer: GameOutcomeNormalizer,
    private val guestTokens: GuestAnalysisTokens,
    private val pgnHeaderTagReader: PgnHeaderTagReader,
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
            return page(account, pageable, canSeeAnalysis = principal != null)
        }

        val account =
            chessAccountRepository.findByPlatformAndUsernameIgnoreCase(platform.name, username)
                ?: return Page.empty()

        return page(account, pageable, canSeeAnalysis = false)
    }

    /**
     * Games of [accountId], readable by any authenticated principal (shared data, see
     * [AccountOwnershipService.resolveSharedAccount]).
     *
     * Throws [AccountNotFoundException] for an unknown account and `UnauthenticatedException` for a guest.
     */
    fun getGames(
        accountId: UUID,
        pageable: Pageable,
        principal: AuthenticatedPrincipal?,
    ): Page<GameDto> {
        val account =
            accountOwnershipService?.resolveSharedAccount(accountId, principal)
                ?: return Page.empty()
        return page(account, pageable, canSeeAnalysis = true)
    }

    /**
     * Guest lookup by [username] on [platform] with an explicit [principal]; same rules as
     * [AccountOwnershipService.resolvePrivateRead] (authenticated callers must use an account id).
     *
     * A guest without the account's [guestToken] sees every game as `NOT_ANALYZED`, with no progress or counts.
     */
    fun getGames(
        username: String,
        platform: Platform,
        pageable: Pageable,
        principal: AuthenticatedPrincipal?,
        guestToken: String? = null,
    ): Page<GameDto> {
        val account =
            accountOwnershipService?.resolvePrivateRead(platform, username, principal)
                ?: chessAccountRepository.findByPlatformAndUsernameIgnoreCase(platform.name, username)
                ?: return Page.empty()
        return page(account, pageable, canSeeAnalysis = guestTokens.matches(account.id, guestToken))
    }

    private fun page(
        account: ChessAccount,
        pageable: Pageable,
        canSeeAnalysis: Boolean,
    ): Page<GameDto> {
        val games = gameRepository.findAllByChessAccountOrderByPlayedAtDesc(account, pageable)
        val reviews =
            queue.read(account.id) { keys ->
                // Reloaded inside the read, so a request recorded meanwhile is seen with its queue entry.
                val fresh = gameRepository.findAllById(games.content.map { it.id }).associateBy { it.id }
                gameReviewReader
                    .review(games.content.map { fresh[it.id] ?: it }, account.username, keys)
                    .associateBy { it.game.id }
            }
        return games.map { it.toDto(reviews.getValue(it.id), account.username, canSeeAnalysis) }
    }

    private fun Game.toDto(
        review: GameReview,
        username: String,
        canSeeAnalysis: Boolean,
    ): GameDto {
        val status = if (canSeeAnalysis) review.status else GameAnalysisStatus.NOT_ANALYZED
        val inProgress = status == GameAnalysisStatus.IN_PROGRESS || status == GameAnalysisStatus.PARTLY_ANALYZED
        val counted = status == GameAnalysisStatus.ANALYZED || status == GameAnalysisStatus.PARTLY_ANALYZED
        val tags = pgnHeaderTagReader.read(pgn)
        return GameDto(
            id = this.id.toString(),
            platformGameId = this.platformGameId,
            timeControl = this.timeControl,
            playedAt = this.playedAt,
            result = review.userColor?.let { gameOutcomeNormalizer.normalize(this, it, username).outcome?.name },
            whiteUsername = this.whiteUsername,
            blackUsername = this.blackUsername,
            pgn = this.pgn,
            analysisStatus = status,
            movesAnalysed = review.evaluated.size.takeIf { inProgress },
            movesTotal = review.movesTotal.takeIf { inProgress },
            mistakeCount = review.userMoves(EvaluationLossSeverity.MISTAKE).takeIf { counted },
            blunderCount = review.userMoves(EvaluationLossSeverity.BLUNDER).takeIf { counted },
            openingName = openingName(tags.ecoUrl),
            eco = tags.eco,
            moveCount = review.replay?.halfMoves,
        )
    }

    // The last path segment of Chess.com's ECOUrl, for example `Ruy-Lopez-Opening` (#889).
    private fun openingName(ecoUrl: String?): String? =
        ecoUrl
            ?.trimEnd('/')
            ?.substringAfterLast('/')
            ?.replace('-', ' ')
            ?.ifBlank { null }
}
