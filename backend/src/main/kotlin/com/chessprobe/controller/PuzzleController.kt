package com.chessprobe.controller

import com.chessprobe.domain.ContinuationMode
import com.chessprobe.domain.Platform
import com.chessprobe.domain.PlayerColor
import com.chessprobe.domain.TimeControl
import com.chessprobe.domain.clustering.ClusterType
import com.chessprobe.dto.ContinuationResponse
import com.chessprobe.dto.MoveEvaluationResponse
import com.chessprobe.dto.PuzzleResponse
import com.chessprobe.dto.PuzzleTag
import com.chessprobe.dto.TrainingAttemptRequest
import com.chessprobe.dto.TrainingAttemptResponse
import com.chessprobe.service.MoveEvaluationService
import com.chessprobe.service.TrainingAttemptService
import com.chessprobe.service.auth.AuthenticatedPrincipal
import com.chessprobe.service.continuation.ContinuationService
import com.chessprobe.service.weakness.ClusterPuzzleService
import com.chessprobe.service.weakness.PuzzleAccount
import com.chessprobe.service.weakness.PuzzleFilter
import com.chessprobe.web.OptionalAuthenticatedPrincipal
import com.chessprobe.web.SessionAuthenticationFilter
import org.springframework.http.ResponseEntity
import org.springframework.web.bind.annotation.GetMapping
import org.springframework.web.bind.annotation.PostMapping
import org.springframework.web.bind.annotation.RequestAttribute
import org.springframework.web.bind.annotation.RequestBody
import org.springframework.web.bind.annotation.RequestMapping
import org.springframework.web.bind.annotation.RequestParam
import org.springframework.web.bind.annotation.RestController
import java.time.Instant
import java.time.temporal.ChronoUnit
import java.util.UUID

/** Puzzle training built from the player's weaknesses: puzzle lists, engine continuations and move checks. */
@RestController
@RequestMapping("/api")
class PuzzleController(
    private val clusterPuzzleService: ClusterPuzzleService? = null,
    private val continuationService: ContinuationService? = null,
    private val moveEvaluationService: MoveEvaluationService? = null,
    private val trainingAttemptService: TrainingAttemptService? = null,
) {
    /**
     * Returns one page of the practice queue: the member positions of the account's active Structural and Dynamic
     * clusters that have an engine best move, grouped by weakness in the recurring-weakness order. Empty when nothing
     * is built. All filters must hold; `tag` repeats and needs every value; absent `playerColor` means both sides.
     *
     * Signed-in callers name an existing `accountId` and are scheduled from their own practice history; guests name a
     * `username` and get the most costly positions first. Every response carries [QUEUE_STARTED_AT_HEADER]; pass it
     * back as [queueStartedAt] to page one queue without later attempts reordering it. [limit] is the page size
     * (raised to 1 if lower). 400 for an invalid value; 404 `CLUSTER_SUPERSEDED` for a replaced [clusterId] and 404
     * for one that is not the account's.
     */
    @GetMapping("/puzzles")
    fun getPuzzles(
        @RequestParam(required = false) platform: Platform?,
        @RequestParam(required = false) username: String?,
        @RequestParam(required = false) accountId: UUID?,
        @RequestParam(required = false) playerColor: PlayerColor?,
        @RequestParam(required = false) clusterId: UUID?,
        @RequestParam(required = false) clusterType: ClusterType?,
        @RequestParam(required = false) tag: List<PuzzleTag>?,
        @RequestParam(required = false) timeControl: TimeControl?,
        @RequestParam(defaultValue = "0") minMistakeCount: Int,
        @RequestParam(defaultValue = "5") limit: Int,
        @RequestParam(defaultValue = "0") page: Int,
        @RequestParam(required = false) queueStartedAt: Instant?,
        @OptionalAuthenticatedPrincipal
        @RequestAttribute(name = SessionAuthenticationFilter.PRINCIPAL_ATTRIBUTE, required = false)
        principal: AuthenticatedPrincipal?,
    ): ResponseEntity<List<PuzzleResponse>> {
        require(minMistakeCount >= 0) { "minMistakeCount must be non-negative" }
        require(page >= 0) { "page must be non-negative" }
        // Stored timestamps have microseconds, so a finer instant could not be compared with them.
        val startedAt = queueStartedAt ?: Instant.now().truncatedTo(ChronoUnit.MICROS)

        val queue =
            requireNotNull(clusterPuzzleService).queue(
                selector = PuzzleAccount(platform ?: Platform.CHESS_COM, username.orEmpty(), accountId),
                filter = PuzzleFilter(clusterId, clusterType, tag.orEmpty().toSet(), timeControl, playerColor, minMistakeCount),
                principal = principal,
                startedAt = startedAt,
            )
        val size = maxOf(1, limit)
        val from = minOf(page.toLong() * size, queue.size.toLong()).toInt()

        return ResponseEntity
            .ok()
            .header(QUEUE_STARTED_AT_HEADER, startedAt.toString())
            .body(queue.drop(from).take(size))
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
     * otherwise, 404 if unknown), optional for a typed-in `fen`; guests must not (401) and their attempt is stored
     * without account or user. 400 for negative durations, an unknown mode or outcome, a missing `solved` or a
     * position not given as exactly one of `positionId` or `fen` with `playerColor`; 404 for an unknown `positionId`.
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

    /** HTTP contract constants of the puzzle endpoints. */
    companion object {
        /** Response header of `GET /api/puzzles` naming the instant its queue was scheduled at. */
        const val QUEUE_STARTED_AT_HEADER = "X-Queue-Started-At"
    }
}
