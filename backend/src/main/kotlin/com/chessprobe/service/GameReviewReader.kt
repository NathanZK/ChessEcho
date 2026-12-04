package com.chessprobe.service

import com.chessprobe.domain.ChessAccount
import com.chessprobe.domain.EngineAnalysis
import com.chessprobe.domain.EvaluationLossSeverity
import com.chessprobe.domain.Game
import com.chessprobe.domain.MoveEvaluation
import com.chessprobe.dto.GameAnalysisStatus
import com.chessprobe.repository.EngineAnalysisRepository
import com.chessprobe.repository.PositionRepository
import org.springframework.stereotype.Component
import java.util.UUID

/** A [ply] whose played move has a stored [evaluation] in its position's [analysis]. */
data class EvaluatedPly(
    val ply: GamePly,
    val analysis: EngineAnalysis,
    val evaluation: MoveEvaluation,
) {
    /** The played move's loss in pawns against the engine's best, or `null` when the scores do not allow one. */
    val evalLoss: Double? = evaluation.weaknessEvaluationLoss(analysis.bestMoveEvalCp, analysis.bestMoveEvalMate)
}

/**
 * A [game] as it can be reviewed now, [replay]ed from its PGN (`null` when unreadable). [userColor] is the account's
 * side, from the stored player names when the PGN cannot be replayed. [evaluated] is empty when [status] is `NOT_ANALYZED` for a game nobody asked to
 * analyse, even if other analyses cover some of its positions.
 */
data class GameReview(
    val game: Game,
    val replay: ReplayedGame?,
    val status: GameAnalysisStatus,
    val evaluated: List<EvaluatedPly>,
    val userColor: String? = replay?.userColor,
) {
    /** Half-moves that can be analysed. */
    val movesTotal: Int get() = replay?.plies?.size ?: 0

    /**
     * The account's own moves that fall in [severity]'s band; the opponent's never count. `null` when the account's
     * side cannot be told apart.
     */
    fun userMoves(severity: EvaluationLossSeverity): Int? {
        val color = userColor ?: return null
        return evaluated.count { it.ply.playerColor == color && EvaluationLossPolicy.classify(it.evalLoss) == severity }
    }
}

/**
 * Derives each game's analysis status and evaluated plies from the stored evaluations at the time of the call, so
 * nothing cached can go stale (#889). The live states come from [AccountAnalysisQueue].
 */
@Component
class GameReviewReader(
    private val queue: AccountAnalysisQueue,
    private val gameParserService: GameParserService,
    private val positionRepository: PositionRepository,
    private val engineAnalysisRepository: EngineAnalysisRepository,
) {
    /**
     * Reviews [games] of the account [username]; [queued] is the account's queue keys, see [AccountAnalysisQueue.keys].
     * Replays every game and loads evaluations only for games that were requested or are queued.
     */
    fun review(
        games: List<Game>,
        username: String,
        queued: List<String>,
    ): List<GameReview> {
        val replays = games.associate { it.id to gameParserService.replay(it, username) }
        val tracked = games.filter { it.analysisRequestedAt != null || jobKey(it) in queued }
        val evaluated = evaluate(tracked.flatMap { replays[it.id]?.plies.orEmpty() })
        return games.map { game ->
            val replay = replays[game.id]
            val plies = if (game in tracked) replay?.plies.orEmpty().mapNotNull { evaluated[it] } else emptyList()
            val color = replay?.userColor ?: storedColor(game, username)
            GameReview(game, replay, status(game, replay, plies.size, queued), plies, color)
        }
    }

    /**
     * Ids of those of [games] (all of [account], duplicates allowed) whose analysis status is `ANALYZED` now, the rule
     * behind every `gameAnalysed` flag. One [review] of the distinct games, so the cost does not grow per caller row.
     */
    fun analysedGameIds(
        games: List<Game>,
        account: ChessAccount,
    ): Set<UUID> =
        review(games.distinctBy { it.id }, account.username, queue.keys(account.id))
            .filter { it.status == GameAnalysisStatus.ANALYZED }
            .map { it.game.id }
            .toSet()

    private fun storedColor(
        game: Game,
        username: String,
    ): String? {
        val white = game.whiteUsername.equals(username, ignoreCase = true)
        val black = game.blackUsername.equals(username, ignoreCase = true)
        return when {
            white && !black -> "WHITE"
            black && !white -> "BLACK"
            else -> null
        }
    }

    /** The evaluations stored for those of [plies] that have one. */
    fun evaluate(plies: List<GamePly>): Map<GamePly, EvaluatedPly> {
        if (plies.isEmpty()) return emptyMap()
        val hashes = plies.associateWith { GameParserService.generateHash(it.fen) }
        val positions = positionRepository.findByHashIn(hashes.values.distinct())
        if (positions.isEmpty()) return emptyMap()
        val hashById = positions.associate { it.id to it.hash }
        val analyses =
            engineAnalysisRepository
                .findByPositionIdInWithMoveEvaluations(hashById.keys)
                .associateBy { hashById.getValue(it.position.id) }
        return plies
            .mapNotNull { ply ->
                val analysis = analyses[hashes.getValue(ply)] ?: return@mapNotNull null
                val evaluation = analysis.moveEvaluations.firstOrNull { it.move == ply.move } ?: return@mapNotNull null
                ply to EvaluatedPly(ply, analysis, evaluation)
            }.toMap()
    }

    private fun status(
        game: Game,
        replay: ReplayedGame?,
        evaluatedCount: Int,
        queued: List<String>,
    ): GameAnalysisStatus {
        val key = jobKey(game)
        return when {
            queued.firstOrNull() == key -> GameAnalysisStatus.IN_PROGRESS
            key in queued -> GameAnalysisStatus.WAITING
            evaluatedCount == 0 -> GameAnalysisStatus.NOT_ANALYZED
            evaluatedCount == replay?.plies?.size -> GameAnalysisStatus.ANALYZED
            else -> GameAnalysisStatus.PARTLY_ANALYZED
        }
    }

    /** The queue key of [game]'s analysis job. */
    fun jobKey(game: Game): String = "game:${game.id}"
}
