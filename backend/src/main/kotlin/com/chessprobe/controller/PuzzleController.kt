package com.chessprobe.controller

import com.chessprobe.domain.ContinuationMode
import com.chessprobe.domain.Platform
import com.chessprobe.domain.PlayerColor
import com.chessprobe.dto.ContinuationResponse
import com.chessprobe.dto.MoveEvaluationResponse
import com.chessprobe.dto.PuzzleResponse
import com.chessprobe.dto.TrainingAttemptRequest
import com.chessprobe.dto.TrainingAttemptResponse
import com.chessprobe.service.AccountOwnershipService
import com.chessprobe.service.MoveEvaluationService
import com.chessprobe.service.TrainingAttemptService
import com.chessprobe.service.WeaknessCalculationService
import com.chessprobe.service.auth.AuthenticatedPrincipal
import com.chessprobe.service.continuation.ContinuationService
import com.chessprobe.web.OptionalAuthenticatedPrincipal
import com.chessprobe.web.SessionAuthenticationFilter
import io.swagger.v3.oas.annotations.Parameter
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.http.ResponseEntity
import org.springframework.web.bind.annotation.GetMapping
import org.springframework.web.bind.annotation.PostMapping
import org.springframework.web.bind.annotation.RequestAttribute
import org.springframework.web.bind.annotation.RequestBody
import org.springframework.web.bind.annotation.RequestMapping
import org.springframework.web.bind.annotation.RequestParam
import org.springframework.web.bind.annotation.RestController

/** Puzzle training built from the player's weaknesses: puzzle lists, engine continuations and move checks. */
@RestController
@RequestMapping("/api")
class PuzzleController(
    private val weaknessCalculationService: WeaknessCalculationService? = null,
    private val continuationService: ContinuationService? = null,
    private val moveEvaluationService: MoveEvaluationService? = null,
    private val trainingAttemptService: TrainingAttemptService? = null,
) {
    @Autowired(required = false)
    private var accountOwnershipService: AccountOwnershipService? = null

    /**
     * Returns one page of puzzles, one per weakness position (same selection and account rules as
     * `GET /api/positions/weaknesses`), with the engine's best move as the target. Signed-in callers get them in
     * the order of their puzzle schedule; guests by recommendation priority. [limit] is the page size (raised to 1
     * if lower). 400 for a negative [minEvalLoss].
     */
    @GetMapping("/puzzles")
    fun getPuzzles(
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
        @RequestParam(defaultValue = "5") limit: Int,
        @RequestParam(defaultValue = "0") page: Int,
        @OptionalAuthenticatedPrincipal
        @RequestAttribute(name = SessionAuthenticationFilter.PRINCIPAL_ATTRIBUTE, required = false)
        principal: AuthenticatedPrincipal?,
    ): ResponseEntity<List<PuzzleResponse>> {
        val threshold = minEvalLoss ?: WeaknessCalculationService.DEFAULT_MIN_EVAL_LOSS
        if (threshold < 0.0) {
            throw IllegalArgumentException("minEvalLoss must be non-negative")
        }

        val weaknesses =
            requireNotNull(weaknessCalculationService).getWeaknesses(
                platform = platform ?: Platform.CHESS_COM,
                username = username.orEmpty(),
                playerColor = playerColor,
                minEvalLoss = threshold,
                minMistakeCount = maxOf(1, minMistakeCount),
                principal = principal.takeIf { accountOwnershipService != null },
                accountId = accountId,
            )

        val pagedWeaknesses =
            weaknesses
                .drop(page * maxOf(1, limit))
                .take(maxOf(1, limit))

        val puzzles =
            pagedWeaknesses.map { w ->
                PuzzleResponse(
                    puzzleId = w.positionId,
                    fen = w.fen,
                    playerColor = w.playerColor,
                    targetMove = w.bestMove,
                    acceptableMoves = w.acceptableMoves,
                    movesPlayed = w.movesPlayed,
                    priority = w.priority,
                    timesReached = w.timesReached,
                    mistakeCount = w.mistakeCount,
                    mistakeRate = w.mistakeRate,
                    evalCp = w.evalCp,
                    gameUrls = w.gameUrls,
                    recommendationPriority = w.recommendationPriority,
                    objectiveEvidenceState = w.objectiveEvidenceState,
                    evidenceCombination = w.evidenceCombination,
                    practicalEvidence = w.practicalEvidence,
                )
            }

        return ResponseEntity.ok(puzzles)
    }

    /**
     * Returns Stockfish continuation candidates for [fen]; `ENGINE` is the only [mode]. Blocks on the engine.
     * Returns an empty 404 when the engine yields no candidates. No session required.
     */
    @GetMapping("/puzzles/continuation")
    fun getContinuation(
        @RequestParam fen: String,
        @RequestParam(defaultValue = "ENGINE") mode: ContinuationMode,
    ): ResponseEntity<ContinuationResponse> {
        val result = requireNotNull(continuationService).getContinuation(fen = fen, mode = mode)
        if (result.candidates.isEmpty()) {
            return ResponseEntity.notFound().build()
        }

        return ResponseEntity.ok(
            ContinuationResponse(
                fen = result.fen,
                requestedMode = result.requestedMode,
                effectiveProvider = result.effectiveProvider,
                candidates = result.candidates,
            ),
        )
    }

    /**
     * Grades [move] (SAN) from [fen] against Stockfish at depth 16, reporting the eval loss in pawns and
     * whether the move is acceptable. Blocks on the engine. 400 for an unloadable FEN or an illegal move. No
     * session required.
     */
    @GetMapping("/puzzles/evaluate-move")
    fun evaluateMove(
        @RequestParam fen: String,
        @RequestParam move: String,
    ): ResponseEntity<MoveEvaluationResponse> {
        val response = requireNotNull(moveEvaluationService).evaluateMove(fen = fen, move = move)
        return ResponseEntity.ok(response)
    }

    /**
     * Saves a training attempt under its client-supplied attempt id and returns what was stored; requires the
     * CSRF header. Signed-in callers must name an existing account (400 `ACCOUNT_SELECTION_REQUIRED`
     * otherwise, 404 if unknown); guests must not (401) and their attempt is stored without account or user.
     * 400 for negative durations or an unknown mode or outcome.
     */
    @PostMapping("/puzzles/attempt")
    fun submitTrainingAttempt(
        @RequestBody request: TrainingAttemptRequest,
        @OptionalAuthenticatedPrincipal
        @RequestAttribute(name = SessionAuthenticationFilter.PRINCIPAL_ATTRIBUTE, required = false)
        principal: AuthenticatedPrincipal?,
    ): ResponseEntity<TrainingAttemptResponse> {
        val response = requireNotNull(trainingAttemptService).submitAttempt(principal, request)
        return ResponseEntity.ok(response)
    }
}
