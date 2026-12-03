package com.chessprobe.service

import com.chessprobe.domain.ChessAccount
import com.chessprobe.domain.Game
import com.chessprobe.domain.Platform
import com.chessprobe.domain.Position
import com.chessprobe.domain.TimeControl
import com.chessprobe.dto.AnalyzedPlyDto
import com.chessprobe.dto.GameAnalysisResponseDto
import com.chessprobe.dto.GameAnalysisStartRequest
import com.chessprobe.dto.GameAnalysisStatus
import com.chessprobe.repository.ChessAccountRepository
import com.chessprobe.repository.GameRepository
import com.chessprobe.repository.PositionOccurrenceRepository
import com.chessprobe.repository.PositionRepository
import com.chessprobe.service.auth.AuthenticatedPrincipal
import org.slf4j.LoggerFactory
import org.springframework.http.HttpStatus
import org.springframework.stereotype.Service
import org.springframework.transaction.support.TransactionTemplate
import org.springframework.web.server.ResponseStatusException
import java.time.Instant
import java.util.UUID

/**
 * A start's outcome; [busy] means no analysis could start for lack of engine capacity, and [response] is the stored
 * analysis either way.
 */
data class GameAnalysisStart(
    val busy: Boolean,
    val response: GameAnalysisResponseDto,
)

/**
 * Analyses a game's every half-move as a background job on [AccountAnalysisQueue] and reads what is stored (#889).
 * Reading never runs the engine. Signed-in callers may analyse any existing game; a guest only a game of the username
 * they name, and reads it with the account's access token.
 */
@Service
class GameAnalysisService(
    private val gameRepository: GameRepository,
    private val chessAccountRepository: ChessAccountRepository,
    private val positionRepository: PositionRepository,
    private val positionOccurrenceRepository: PositionOccurrenceRepository,
    private val engineAnalysisService: EngineAnalysisService,
    private val queue: AccountAnalysisQueue,
    private val gameReviewReader: GameReviewReader,
    private val gameParserService: GameParserService,
    private val gameOutcomeNormalizer: GameOutcomeNormalizer,
    private val decisionTimingPolicy: DecisionTimingPolicy,
    private val guestTokens: GuestAnalysisTokens,
    private val accountOwnershipService: AccountOwnershipService,
    private val transactionTemplate: TransactionTemplate,
) {
    private val log = LoggerFactory.getLogger(javaClass)

    /**
     * The stored analysis of game [gameId]. Throws [ResponseStatusException] 404 for an unknown game, and for a guest
     * without the access token of the game's account.
     */
    fun read(
        gameId: UUID,
        principal: AuthenticatedPrincipal?,
        guestToken: String?,
    ): GameAnalysisResponseDto {
        val game = findGame(gameId)
        val accountId = game.chessAccount.id
        if (principal != null) {
            accountOwnershipService.resolveSharedAccount(accountId, principal)
        } else if (!guestTokens.matches(accountId, guestToken)) {
            throw notFound(gameId)
        }
        return describe(gameId, account(accountId))
    }

    /**
     * Starts analysis of the game's unevaluated plies, or joins the queued job for it; returns without waiting.
     *
     * Reports [GameAnalysisStart.busy], recording nothing, when the account has no job, plies are left and no engine
     * permit is free. A guest names the account in [request]: [IllegalArgumentException] without a username, 404 when
     * the game belongs to another account, [AnalysisAlreadyRunningException] see [GuestAnalysisTokens.admit].
     */
    fun start(
        gameId: UUID,
        principal: AuthenticatedPrincipal?,
        request: GameAnalysisStartRequest?,
        guestToken: String?,
    ): GameAnalysisStart {
        val game = findGame(gameId)
        val account = if (principal == null) guestAccount(game, request) else account(game.chessAccount.id)
        if (principal != null) accountOwnershipService.resolveSharedAccount(account.id, principal)

        val plies = gameParserService.replay(game, account.username)?.plies.orEmpty()
        return queue.locked {
            val keys = queue.keys(account.id)
            val evaluated = gameReviewReader.evaluate(plies)
            val missing = plies.filterNot { it in evaluated }
            if (keys.isEmpty() && missing.isNotEmpty() && !queue.hasCapacity()) {
                val mayRead = principal != null || guestTokens.matches(account.id, guestToken)
                GameAnalysisStart(true, describe(gameId, account, mayRead))
            } else {
                val token =
                    if (principal == null) guestTokens.admit(account.id, guestToken, busy = keys.isNotEmpty()) else null
                request(game, account.id, plies, missing)
                GameAnalysisStart(false, describe(gameId, account).copy(accessToken = token))
            }
        }
    }

    private fun request(
        game: Game,
        accountId: UUID,
        plies: List<GamePly>,
        missing: List<GamePly>,
    ) {
        if (plies.isNotEmpty()) gameRepository.markAnalysisRequested(game.id)
        if (missing.isNotEmpty()) {
            queue.submit(accountId, gameReviewReader.jobKey(game), {}) { run(game.id, missing) }
        }
    }

    private fun findGame(gameId: UUID): Game = gameRepository.findById(gameId).orElseThrow { notFound(gameId) }

    private fun notFound(gameId: UUID) = ResponseStatusException(HttpStatus.NOT_FOUND, "Game not found: $gameId")

    private fun account(accountId: UUID): ChessAccount = chessAccountRepository.findById(accountId).orElseThrow()

    private fun guestAccount(
        game: Game,
        request: GameAnalysisStartRequest?,
    ): ChessAccount {
        val username = request?.username
        require(!username.isNullOrBlank()) { "A username is required to analyse a game without signing in" }
        val account =
            accountOwnershipService.resolvePrivateRead(request.platform ?: Platform.CHESS_COM, username, null)
        if (account.id != game.chessAccount.id) throw notFound(game.id)
        return account
    }

    private fun run(
        gameId: UUID,
        missing: List<GamePly>,
    ): () -> Unit {
        // First-occurrence order, so the earliest mistakes appear first.
        val byPosition = missing.groupBy { GameParserService.generateHash(it.fen) }
        for ((hash, plies) in byPosition) {
            val ran =
                queue.withPermit {
                    runCatching {
                        engineAnalysisService.analyzePosition(position(hash, plies.first().fen), null, plies.map { it.move })
                    }.onFailure { log.error("Failed to analyse a position of game {}", gameId, it) }
                }
            if (!ran) break
        }
        return {}
    }

    private fun position(
        hash: String,
        fen: String,
    ): Position =
        checkNotNull(
            transactionTemplate.execute {
                positionRepository.insertIfAbsent(UUID.randomUUID(), hash, fen, Instant.now())
                positionRepository.findByHash(hash)
            },
        )

    private fun describe(
        gameId: UUID,
        account: ChessAccount,
        includeAnalysis: Boolean = true,
    ): GameAnalysisResponseDto =
        queue.read(account.id) { keys ->
            val game = findGame(gameId)
            val review = gameReviewReader.review(listOf(game), account.username, keys).single()
            val evaluated = if (includeAnalysis) review.evaluated else emptyList()
            GameAnalysisResponseDto(
                gameId = game.id,
                whiteUsername = game.whiteUsername ?: "",
                blackUsername = game.blackUsername ?: "",
                timeControl = game.timeControl,
                playedAt = game.playedAt,
                result = result(review, account.username),
                analysisStatus = if (includeAnalysis) review.status else GameAnalysisStatus.NOT_ANALYZED,
                movesAnalysed = evaluated.size,
                movesTotal = review.movesTotal,
                plies = plyDtos(game, evaluated),
            )
        }

    private fun result(
        review: GameReview,
        username: String,
    ): String? = review.userColor?.let { gameOutcomeNormalizer.normalize(review.game, it, username).outcome?.name }

    private fun plyDtos(
        game: Game,
        evaluated: List<EvaluatedPly>,
    ): List<AnalyzedPlyDto> {
        if (evaluated.isEmpty()) return emptyList()
        // Occurrences exist only for the account's own moves, so only those plies carry clock data.
        val decisionTimes =
            positionOccurrenceRepository
                .findAllByGameIdOrderByPlyNumberAsc(game.id)
                .associate { it.plyNumber to it.decisionTimeMs }
        val timeControl = TimeControl.fromExternal(game.timeControl)
        return evaluated.map { (ply, analysis, evaluation) ->
            val decisionTimeMs = decisionTimes[ply.plyNumber]
            val loss = evaluation.weaknessEvaluationLoss(analysis.bestMoveEvalCp, analysis.bestMoveEvalMate)
            AnalyzedPlyDto(
                plyNumber = ply.plyNumber,
                movePlayed = ply.move,
                playerColor = ply.playerColor,
                preMoveFen = ply.fen,
                decisionTimeMs = decisionTimeMs,
                decisionSeverity = decisionTimeMs?.let { decisionTimingPolicy.classify(timeControl, it) },
                bestMove = analysis.bestMove,
                bestEvalCp = analysis.bestMoveEvalCp,
                evalCp = evaluation.evalCp,
                evalLoss = loss,
                weaknessSeverity = EvaluationLossPolicy.classify(loss),
            )
        }
    }
}
