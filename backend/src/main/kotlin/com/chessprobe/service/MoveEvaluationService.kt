package com.chessprobe.service

import com.chessprobe.dto.MoveEvaluationResponse
import com.github.bhlangonijr.chesslib.Board
import org.slf4j.LoggerFactory
import org.springframework.beans.factory.annotation.Value
import org.springframework.stereotype.Service
import kotlin.math.round

/**
 * Grades a single exploration move against Stockfish's best move, using the `engine.exploration.max-eval-loss`
 * threshold (pawns) to decide whether it is acceptable.
 */
@Service
class MoveEvaluationService(
    private val stockfishService: StockfishService,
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
     * Evaluates [move] (SAN) from [fen] at depth 16, reusing the MultiPV-5 search when the move is among the top five
     * and otherwise running a dedicated single-move search.
     *
     * The response's eval loss is in pawns, rounded to two decimals; when no comparable score is available for the
     * move (for example an inconclusive mate defence) the loss is reported as 0.0 and the move counts as acceptable.
     * Mate scores map to roughly ±10000 cp in the centipawn fields. Blocks on Stockfish subprocesses.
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
        val userEvalCp: Int? = scoreToCp(userScore)

        val rawLoss = EvaluationLossPolicy.calculateEvalLoss(bestCandidate.score, userScore) ?: 0.0
        val evalLoss = round(rawLoss * 100.0) / 100.0
        val acceptable = evalLoss <= explorationMaxEvalLoss

        return MoveEvaluationResponse(
            fen = fen,
            move = move,
            bestMove = bestMove,
            bestEvalCp = bestEvalCp,
            evalCp = userEvalCp,
            evalLoss = evalLoss,
            maxEvalLoss = explorationMaxEvalLoss,
            threshold = explorationMaxEvalLoss,
            acceptable = acceptable,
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
