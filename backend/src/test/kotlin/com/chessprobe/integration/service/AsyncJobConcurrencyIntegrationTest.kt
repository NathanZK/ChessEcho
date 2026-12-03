package com.chessprobe.integration.service

import com.chessprobe.AbstractIntegrationTest
import com.chessprobe.domain.ChessAccount
import com.chessprobe.domain.Platform
import com.chessprobe.domain.PlayerColor
import com.chessprobe.domain.TimeControl
import com.chessprobe.dto.ImportGamesRequest
import com.chessprobe.service.GameImportService
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Test
import org.springframework.beans.factory.annotation.Autowired
import java.util.UUID
import java.util.concurrent.Callable
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import kotlin.test.assertEquals
import kotlin.test.assertNotEquals
import kotlin.test.assertTrue

/**
 * Active-job exclusion is a database-backed invariant, not a check-then-insert
 * convention. A losing transaction must roll back completely, while terminal
 * jobs remain reusable for a later import.
 */
class AsyncJobConcurrencyIntegrationTest : AbstractIntegrationTest() {
    @Autowired
    private lateinit var gameImportService: GameImportService

    private val accountsToClean = mutableListOf<ChessAccount>()

    @AfterEach
    fun cleanUp() {
        for (account in accountsToClean) {
            val accountId = account.id ?: continue
            asyncJobRepository.findByChessAccountIdAndStatusIn(accountId, listOf("QUEUED", "PROCESSING"))?.let {
                it.status = "FAILED"
                asyncJobRepository.saveAndFlush(it)
            }
            drainAsyncWorkerQuiescence(accountId = accountId)
        }
        for (account in accountsToClean) {
            val accountId = account.id ?: continue
            val context = cleanTenantData(accountId = accountId)
            assertTenantQuarantined(context)
        }
        accountsToClean.clear()
    }

    @Test
    fun `concurrent creation leaves exactly one active job and no orphan from the loser`() {
        val request = request("job-race-${UUID.randomUUID()}")
        seedAccount(request.username!!)
        val start = CountDownLatch(1)
        val pool = Executors.newFixedThreadPool(2)
        try {
            val futures =
                (1..2).map {
                    pool.submit(
                        Callable {
                            start.await(10, TimeUnit.SECONDS)
                            runCatching { gameImportService.startImportJob(request, null) }
                        },
                    )
                }
            start.countDown()
            val outcomes = futures.map { it.get(30, TimeUnit.SECONDS) }

            assertTrue(outcomes.all { it.isSuccess }, "both concurrent starts must succeed")
            val starts = outcomes.map { it.getOrThrow() }
            assertEquals(1, starts.map { it.job.id }.toSet().size, "both requests must receive the same job")
            assertEquals(1, starts.count { !it.adopted }, "exactly one request creates the job")
            assertEquals(1, starts.count { it.adopted }, "the other adopts it")
            val persisted = asyncJobRepository.findAll().filter { it.username == request.username }
            assertEquals(1, persisted.size, "no second job may be created")
            assertTrue(persisted.single().status in setOf("QUEUED", "PROCESSING"))
        } finally {
            pool.shutdownNow()
        }
    }

    @Test
    fun `terminal jobs can be reused without violating the one-active-job invariant`() {
        val request = request("terminal-reuse-${UUID.randomUUID()}")
        seedAccount(request.username!!)
        val terminal = gameImportService.createImportJob(request)
        terminal.status = "COMPLETED"
        asyncJobRepository.saveAndFlush(terminal)

        val replacement = gameImportService.createImportJob(request)

        assertNotEquals(terminal.id, replacement.id)
        assertEquals("COMPLETED", asyncJobRepository.findById(terminal.id).orElseThrow().status)
        assertEquals(
            replacement.id,
            asyncJobRepository.findByUsernameAndStatusIn(request.username, listOf("QUEUED", "PROCESSING"))?.id,
        )
    }

    @Test
    fun `a second start adopts the active job and a later terminal retry creates a new one`() {
        val request = request("rollback-${UUID.randomUUID()}")
        seedAccount(request.username!!)
        val first = gameImportService.createImportJob(request)

        val adopted = gameImportService.startImportJob(request, null)
        assertTrue(adopted.adopted)
        assertEquals(first.id, adopted.job.id)
        assertEquals(1, asyncJobRepository.findAll().count { it.username == request.username })

        first.status = "FAILED"
        asyncJobRepository.saveAndFlush(first)
        val retry = gameImportService.createImportJob(request)
        assertNotEquals(first.id, retry.id)
        assertEquals(2, asyncJobRepository.findAll().count { it.username == request.username })
    }

    private fun request(username: String): ImportGamesRequest =
        ImportGamesRequest(
            username = username,
            platform = com.chessprobe.domain.Platform.CHESS_COM,
            timeControls = listOf(TimeControl.BLITZ),
            playerColor = PlayerColor.BOTH,
        )

    private fun seedAccount(username: String): ChessAccount {
        val account =
            chessAccountRepository.saveAndFlush(
                ChessAccount(
                    platform = Platform.CHESS_COM.name,
                    username = username,
                ),
            )
        accountsToClean.add(account)
        return account
    }
}
