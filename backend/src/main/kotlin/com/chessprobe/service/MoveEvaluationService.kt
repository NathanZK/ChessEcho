package com.chessprobe.service

import com.chessprobe.dto.MoveEvaluationResponse
import com.chessprobe.repository.EngineAnalysisRepository
import com.chessprobe.repository.PositionRepository
import com.chessprobe.similarity.PositionDocument
import com.github.bhlangonijr.chesslib.Board
import org.slf4j.LoggerFactory
import org.springframework.beans.factory.annotation.Value
import org.springframework.stereotype.Service
import kotlin.math.round

/**
 * Grades a single exploration move against Stockfish's best move, using the `engine.exploration.max-eval-loss`
 * threshold (pawns) to decide whether it is acceptable. Stored engine analysis of the position is preferred over a
 * new Stockfish search (read-only; nothing is persisted).
 */
@Service
class MoveEvaluationService(
    private val stockfishService: StockfishService,
    private val positionRepository: PositionRepository,
    private val engineAnalysisRepository: EngineAnalysisRepository,
    @Value("\${engine.exploration.max-eval-loss:0.80}")
    private val explorationMaxEvalLoss: Double = DEFAULT_EXPLORATION_MAX_EVAL_LOSS,
) {
    private val log = LoggerFactory.getLogger(javaClass)

    /** Defaults applied when the corresponding `engine.exploration` property is unset. */
    companion object {
        /** Default acceptable evaluation loss, in pawns, when `engine.exploration.max-eval-loss` is unset. */
        const val DEFAULT_EXPLORATION_MAX_EVAL_LOSS = 0.80
    }

    /**
     * Evaluates [move] (SAN) from [fen].
     *
     * Stored analysis first: when the position (looked up by its canonical four-field hash, so move counters are
     * ignored) has stored engine analysis with a best move and a stored eval loss for [move], that stored result is
     * returned at whatever depth it was analysed, without starting Stockfish. Otherwise Stockfish searches at depth
     * 16, reusing the MultiPV-5 search when the move is among the top five and otherwise running a dedicated
     * single-move search; this path blocks on Stockfish subprocesses.
     *
     * The response's eval loss is in pawns, rounded to two decimals. A null `evalCp` means the move could not be
     * scored against the best move (for example an inconclusive defence against a forced mate); the loss is then
     * reported as 0.0 and the move counts as acceptable. Mate scores map to roughly ±10000 cp in the centipawn
     * fields.
     *
     * @throws IllegalArgumentException when [fen] cannot be loaded or [move] is illegal or unparseable there.
     * @throws IllegalStateException when Stockfish returns no candidate moves.
     */
    fun evaluateMove(
        fen: String,
        move: String,
    ): MoveEvaluationResponse {
        val board = Board()
        try {
            board.loadFromFen(fen)
        } catch (e: Exception) {
            throw IllegalArgumentException("Invalid FEN position: $fen", e)
        }

        val isLegal =
            try {
                if (board.doMove(move)) {
                    board.undoMove()
                    true
                } else {
                    false
                }
            } catch (ignored: Exception) {
                false
            }

        if (!isLegal) {
            throw IllegalArgumentException("Illegal or unparseable move '$move' for FEN '$fen'")
        }

        storedEvaluation(fen, move)?.let { return it }

        // 1. Obtain baseline best move and MultiPV candidates
        val candidates = stockfishService.analyzeMultiPv(fen = fen, depth = 16, multiPv = 5)
        val bestCandidate =
            candidates.firstOrNull()
                ?: throw IllegalStateException("Stockfish produced no candidate moves for FEN: $fen")

        val bestMove = bestCandidate.move
        val bestEvalCp = scoreToCp(bestCandidate.score)

        // 2. Obtain evaluation score for the exact requested move
        val matchingCandidate = candidates.find { it.move == move }
        val userScore: EvalScore? =
            if (matchingCandidate != null) {
                matchingCandidate.score
            } else {
                log.debug("Move {} not in MultiPV=5 for FEN {}, running single move evaluation...", move, fen)
                val singleAnalysis = stockfishService.evaluateSingleMove(fen = fen, sanMove = move, depth = 16)
                singleAnalysis?.score
            }
        // A null loss means the move cannot be compared (PO-DEC-05), so it is reported unscored.
        val rawLoss = EvaluationLossPolicy.calculateEvalLoss(bestCandidate.score, userScore)
        val userEvalCp: Int? = if (rawLoss == null) null else scoreToCp(userScore)

        return response(fen, move, bestMove, bestEvalCp, userEvalCp, rawLoss ?: 0.0)
    }

    private fun storedEvaluation(
        fen: String,
        move: String,
    ): MoveEvaluationResponse? {
        val position =
            positionRepository.findByHash(GameParserService.generateHash(PositionDocument.canonicalizeFen(fen)))
                ?: return null
        val analysis = engineAnalysisRepository.findByPositionIdWithMoveEvaluations(position.id) ?: return null
        val bestMove = analysis.bestMove ?: return null
        val stored = analysis.moveEvaluations.find { it.move == move } ?: return null
        val loss = stored.evalLossFromBest ?: return null
        return response(
            fen = fen,
            move = move,
            bestMove = bestMove,
            bestEvalCp = scoreToCp(EvalScore(analysis.bestMoveEvalCp, analysis.bestMoveEvalMate)),
            evalCp = scoreToCp(EvalScore(stored.evalCp, stored.evalMate)),
            rawLoss = loss,
        )
    }

    private fun response(
        fen: String,
        move: String,
        bestMove: String,
        bestEvalCp: Int?,
        evalCp: Int?,
        rawLoss: Double,
    ): MoveEvaluationResponse {
        val evalLoss = round(rawLoss * 100.0) / 100.0
        return MoveEvaluationResponse(
            fen = fen,
            move = move,
            bestMove = bestMove,
            bestEvalCp = bestEvalCp,
            evalCp = evalCp,
            evalLoss = evalLoss,
            maxEvalLoss = explorationMaxEvalLoss,
            threshold = explorationMaxEvalLoss,
            acceptable = evalLoss <= explorationMaxEvalLoss,
        )
    }

    private fun scoreToCp(score: EvalScore?): Int? {
        if (score == null) return null
        if (score.cp != null) return score.cp
        if (score.mate != null) {
            return if (score.mate > 0) 10000 - (score.mate * 10) else -10000 - (score.mate * 10)
        }
        return null
    }
}
