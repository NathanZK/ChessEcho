package com.chessprobe.service

import com.chessprobe.domain.AccountAnalysis
import com.chessprobe.domain.AnalysisRunState
import com.chessprobe.dto.AccountAnalysisResponse
import com.chessprobe.dto.AccountAnalysisState
import com.chessprobe.repository.AccountAnalysisRepository
import com.chessprobe.repository.EngineAnalysisRepository
import com.chessprobe.repository.GameRepository
import com.chessprobe.service.auth.UnauthenticatedException
import org.springframework.beans.factory.annotation.Value
import org.springframework.stereotype.Service
import java.util.UUID

/** A start's outcome: [accepted] when a job was started or joined, [response] the state to return. */
data class AccountAnalysisStart(
    val accepted: Boolean,
    val response: AccountAnalysisResponse,
)

/**
 * Engine analysis of an account's eligible unanalysed positions, started on request (#897). Import never starts it.
 * Runs on [AccountAnalysisQueue], so it never overlaps a game analysis of the same account.
 */
@Service
class AccountAnalysisService(
    private val queue: AccountAnalysisQueue,
    private val accountAnalysisRepository: AccountAnalysisRepository,
    private val gameRepository: GameRepository,
    private val engineAnalysisRepository: EngineAnalysisRepository,
    private val engineAnalysisOrchestrator: EngineAnalysisOrchestrator,
    private val guestTokens: GuestAnalysisTokens,
    @Value("\${chess.analysis.min-occurrences:5}")
    private val minOccurrences: Long = EngineAnalysisOrchestrator.DEFAULT_MIN_OCCURRENCES,
) {
    /**
     * The account's analysis state.
     *
     * A [guest] reads the account's last run only with the account's token. Without it, a run a guest started is
     * refused ([UnauthenticatedException]); otherwise only the state of the stored data is returned, with nothing of
     * a signed-in user's run: never `RUNNING`, `STOPPED` or `PARTLY_ANALYSED`, and no progress.
     */
    fun status(
        accountId: UUID,
        guest: Boolean,
        guestToken: String?,
    ): AccountAnalysisResponse =
        queue.read(accountId) { keys ->
            // Checked inside the read, so a job started meanwhile is never shown to a caller without the token.
            val mayReadRun = !guest || guestTokens.matches(accountId, guestToken)
            if (!mayReadRun && accountAnalysisRepository.findById(accountId).orElse(null)?.runByGuest == true) {
                throw UnauthenticatedException("A valid analysis access token is required")
            }
            describe(accountId, running = mayReadRun && JOB_KEY in keys, includeRun = mayReadRun)
        }

    /**
     * Starts analysis of the account's pending positions, or joins the running one; does nothing when none is pending.
     *
     * @throws AnalysisAlreadyRunningException see [GuestAnalysisTokens.admit].
     */
    fun start(
        accountId: UUID,
        guest: Boolean,
        guestToken: String?,
    ): AccountAnalysisStart =
        queue.locked {
            val keys = queue.keys(accountId)
            val token = if (guest) guestTokens.admit(accountId, guestToken, busy = keys.isNotEmpty()) else null
            if (JOB_KEY in keys) {
                AccountAnalysisStart(true, describe(accountId, running = true).copy(accessToken = token))
            } else {
                val pending = gameRepository.findPendingPositionIds(accountId, minOccurrences).toSet()
                if (pending.isEmpty()) {
                    AccountAnalysisStart(false, describe(accountId, running = false).copy(accessToken = token))
                } else {
                    queue.submit(accountId, JOB_KEY, { recordStart(accountId, pending, guest) }) { run(accountId, pending) }
                    val running = AccountAnalysisResponse(AccountAnalysisState.RUNNING, 0, pending.size)
                    AccountAnalysisStart(true, running.copy(accessToken = token))
                }
            }
        }

    private fun describe(
        accountId: UUID,
        running: Boolean,
        includeRun: Boolean = true,
    ): AccountAnalysisResponse {
        val record = if (includeRun) accountAnalysisRepository.findById(accountId).orElse(null) else null
        val queued = record?.queuedPositionIds.orEmpty()
        val analysed = countAnalysed(queued)
        if (running) return AccountAnalysisResponse(AccountAnalysisState.RUNNING, analysed, queued.size)

        val newGames = gameRepository.countGamesWithPendingPositions(accountId, minOccurrences).toInt()
        val state =
            when {
                !gameRepository.existsByChessAccountId(accountId) -> AccountAnalysisState.NO_GAMES
                newGames == 0 -> AccountAnalysisState.ANALYSED
                analysed < queued.size -> unfinishedState(record?.runState)
                gameRepository.analysedEligiblePositionFlag(accountId, minOccurrences) > 0 -> AccountAnalysisState.ANALYSED
                else -> AccountAnalysisState.NOT_ANALYSED
            }
        val unfinished = state == AccountAnalysisState.STOPPED || state == AccountAnalysisState.PARTLY_ANALYSED
        return AccountAnalysisResponse(
            state = state,
            positionsAnalysed = analysed.takeIf { unfinished },
            positionsTotal = queued.size.takeIf { unfinished },
            newGamesSinceAnalysis = newGames,
        )
    }

    // A record still RUNNING with no job in the queue lost its worker.
    private fun unfinishedState(runState: AnalysisRunState?): AccountAnalysisState =
        if (runState == AnalysisRunState.PARTLY_ANALYSED) AccountAnalysisState.PARTLY_ANALYSED else AccountAnalysisState.STOPPED

    private fun countAnalysed(positionIds: Set<UUID>): Int =
        if (positionIds.isEmpty()) 0 else engineAnalysisRepository.countAnalysedPositions(positionIds).toInt()

    private fun recordStart(
        accountId: UUID,
        pending: Set<UUID>,
        guest: Boolean,
    ) = save(accountId) {
        runState = AnalysisRunState.RUNNING
        queuedPositionIds = pending
        runByGuest = guest
    }

    private fun run(
        accountId: UUID,
        positionIds: Set<UUID>,
    ): () -> Unit {
        // One position per permit, so a long job does not hold engine capacity between positions.
        val outOfCapacity =
            positionIds.any { id -> !queue.withPermit { engineAnalysisOrchestrator.analyzeAffectedPositions(setOf(id)) } }
        return {
            val outcome =
                when {
                    countAnalysed(positionIds) == positionIds.size -> AnalysisRunState.COMPLETED
                    outOfCapacity -> AnalysisRunState.PARTLY_ANALYSED
                    else -> AnalysisRunState.STOPPED
                }
            save(accountId) { runState = outcome }
        }
    }

    // Writers never overlap: a start writes under the queue lock when no account job is queued, a job writes its outcome
    // while still queued, and a token is only written when nothing is queued.
    private fun save(
        accountId: UUID,
        change: AccountAnalysis.() -> Unit,
    ) {
        val record = accountAnalysisRepository.findById(accountId).orElseGet { AccountAnalysis(accountId) }
        record.change()
        accountAnalysisRepository.save(record)
    }

    private companion object {
        const val JOB_KEY = "account"
    }
}
