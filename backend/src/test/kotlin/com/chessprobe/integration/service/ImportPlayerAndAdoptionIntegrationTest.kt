package com.chessprobe.integration.service

import com.chessprobe.domain.ImportFailureReason
import com.chessprobe.domain.Platform
import com.chessprobe.domain.PlayerColor
import com.chessprobe.domain.TimeControl
import com.chessprobe.dto.AccountAssociationRequest
import com.chessprobe.dto.ImportGamesRequest
import com.chessprobe.service.AccountOwnershipService
import com.chessprobe.service.ChessComBusyException
import com.chessprobe.service.ChessComUnavailableException
import com.chessprobe.service.ForbiddenAccountException
import com.chessprobe.service.PlayerNotFoundException
import com.chessprobe.service.auth.AuthenticatedPrincipal
import org.junit.jupiter.api.Test
import org.mockito.kotlin.any
import org.mockito.kotlin.eq
import org.mockito.kotlin.never
import org.mockito.kotlin.times
import org.mockito.kotlin.verify
import org.mockito.kotlin.whenever
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.web.client.HttpServerErrorException
import org.springframework.web.client.ResourceAccessException
import java.util.UUID
import java.util.concurrent.Callable
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNotEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** #896 (confirm the player, report why an import failed, count games found) and #910 (adopt an active import). */
class ImportPlayerAndAdoptionIntegrationTest : GameImportServiceBaseIntegrationTest() {
    @Autowired
    private lateinit var ownership: AccountOwnershipService

    private fun name(prefix: String) = "$prefix-${UUID.randomUUID().toString().take(8)}".also(::trackTestUsername)

    private fun guest(
        username: String,
        from: String? = null,
        to: String? = null,
        colour: PlayerColor = PlayerColor.BOTH,
    ) = ImportGamesRequest(
        username = username,
        platform = Platform.CHESS_COM,
        timeControls = listOf(TimeControl.BLITZ),
        playerColor = colour,
        fromDate = from,
        toDate = to,
    )

    private fun principal(): AuthenticatedPrincipal = AuthenticatedPrincipal(createTestUser().id, devPrincipal = false)

    // ---- #896 AC1-AC3: confirm the player ----

    @Test
    fun `a guest import for a player Chess-com does not know creates nothing`() {
        val username = name("ghost")
        whenever(chessComClient.playerExists(username)).thenReturn(false)

        assertFailsWith<PlayerNotFoundException> { gameImportService.startImportJob(guest(username), null) }

        assertNull(chessAccountRepository.findByPlatformAndUsernameIgnoreCase("CHESS_COM", username))
        assertTrue(asyncJobRepository.findAll().none { it.username == username })
    }

    @Test
    fun `connecting a player Chess-com does not know creates no account or connection`() {
        val username = name("ghost")
        val user = principal()
        whenever(chessComClient.playerExists(username)).thenReturn(false)

        assertFailsWith<PlayerNotFoundException> {
            ownership.associate(user, AccountAssociationRequest("CHESS_COM", username))
        }

        assertNull(chessAccountRepository.findByPlatformAndUsernameIgnoreCase("CHESS_COM", username))
        assertTrue(ownership.listOwnedAccounts(user).isEmpty())
    }

    @Test
    fun `an unreachable Chess-com is reported as unavailable on both entry points and creates nothing`() {
        val username = name("flaky")
        whenever(chessComClient.playerExists(any())).thenThrow(ChessComUnavailableException(RuntimeException("down")))

        assertFailsWith<ChessComUnavailableException> { gameImportService.startImportJob(guest(username), null) }
        assertFailsWith<ChessComUnavailableException> {
            ownership.associate(principal(), AccountAssociationRequest("CHESS_COM", username))
        }

        assertNull(chessAccountRepository.findByPlatformAndUsernameIgnoreCase("CHESS_COM", username))
    }

    @Test
    fun `connecting the same name in another case reuses the one account and keeps the first spelling`() {
        val lower = name("case")
        val upper = lower.uppercase()
        val first = ownership.associate(principal(), AccountAssociationRequest("CHESS_COM", lower))
        val second = ownership.associate(principal(), AccountAssociationRequest("CHESS_COM", upper))

        assertTrue(first.created)
        assertEquals(false, second.created)
        assertEquals(first.account.id, second.account.id)
        assertEquals(lower, second.account.username)
        assertEquals(1, chessAccountRepository.findAll().count { it.username.equals(lower, ignoreCase = true) })
        verify(chessComClient, times(1)).playerExists(any())
    }

    @Test
    fun `a user who already has a connection is refused before any Chess-com lookup`() {
        val user = principal()
        ownership.associate(user, AccountAssociationRequest("CHESS_COM", name("first")))
        val other = name("other")
        whenever(chessComClient.playerExists(other)).thenReturn(false)

        assertFailsWith<com.chessprobe.service.AccountConnectionLimitReachedException> {
            ownership.associate(user, AccountAssociationRequest("CHESS_COM", other))
        }

        verify(chessComClient, never()).playerExists(eq(other))
    }

    @Test
    fun `a guest import in a different case reuses the account and keeps the first spelling`() {
        val lower = name("guestcase")
        val first = gameImportService.startImportJob(guest(lower), null)
        first.job.status = "FAILED"
        asyncJobRepository.saveAndFlush(first.job)

        val second = gameImportService.startImportJob(guest(lower.uppercase()), null)

        assertEquals(first.job.chessAccount?.id, second.job.chessAccount?.id)
        assertEquals(lower, second.job.username)
        assertEquals(1, chessAccountRepository.findAll().count { it.username.equals(lower, ignoreCase = true) })
        verify(chessComClient, times(1)).playerExists(any())
    }

    // ---- #896 AC4: gamesFound ----

    @Test
    fun `a period with no archive finds no games`() {
        val username = name("empty")
        whenever(chessComClient.fetchArchiveUrls(username)).thenReturn(emptyList())

        val job = gameImportService.startImportJob(guest(username), null).job
        gameImportService.executeImportJob(job.id)
        val done = awaitTerminalJob(job.id)

        assertEquals("COMPLETED", done.status)
        assertEquals(0, done.gamesFound)
    }

    @Test
    fun `games already imported are still found`() {
        val username = name("again")
        val url = "https://api.chess.com/pub/player/$username/games/2024/01"
        whenever(chessComClient.fetchArchiveUrls(username)).thenReturn(listOf(url))
        whenever(
            chessComClient.fetchMonthlyGames(url),
        ).thenReturn(listOf(importGame("https://www.chess.com/game/live/$username-1", username)))

        val first = gameImportService.startImportJob(guest(username), null).job
        gameImportService.executeImportJob(first.id)
        val firstDone = awaitTerminalJob(first.id)
        assertEquals(1, firstDone.gamesImported)
        assertEquals(1, firstDone.gamesFound)

        val second = gameImportService.startImportJob(guest(username), null).job
        gameImportService.executeImportJob(second.id)
        val secondDone = awaitTerminalJob(second.id)
        assertEquals(0, secondDone.gamesImported)
        assertEquals(1, secondDone.gamesFound)
    }

    // ---- #896 AC5: failure reasons ----

    private fun failedWith(
        prefix: String,
        failure: Throwable,
    ): com.chessprobe.domain.AsyncJob {
        val username = name(prefix)
        whenever(chessComClient.fetchArchiveUrls(username)).thenThrow(failure)
        val job = gameImportService.startImportJob(guest(username), null).job
        gameImportService.executeImportJob(job.id)
        return awaitTerminalJob(job.id)
    }

    @Test
    fun `each kind of failure is reported as a short reason code`() {
        assertEquals(ImportFailureReason.CHESS_COM_UNREACHABLE, failedWith("net", ResourceAccessException("secret host")).failureReason)
        assertEquals(
            ImportFailureReason.CHESS_COM_UNREACHABLE,
            failedWith("srv", HttpServerErrorException(org.springframework.http.HttpStatus.BAD_GATEWAY)).failureReason,
        )
        assertEquals(
            ImportFailureReason.CHESS_COM_BUSY,
            failedWith("busy", ChessComBusyException("Timed out waiting for lock")).failureReason,
        )
        assertEquals(
            ImportFailureReason.CHESS_COM_BUSY,
            failedWith(
                "rate",
                org.springframework.web.client
                    .HttpClientErrorException(org.springframework.http.HttpStatus.TOO_MANY_REQUESTS),
            ).failureReason,
        )
        assertEquals(ImportFailureReason.PLAYER_NOT_FOUND, failedWith("gone", PlayerNotFoundException("gone")).failureReason)
        val internal = failedWith("bug", IllegalStateException("secret detail"))
        assertEquals(ImportFailureReason.INTERNAL, internal.failureReason)
        assertEquals("FAILED", internal.status)
    }

    // ---- #910: adoption ----

    @Test
    fun `a second start adopts the active job with the starter's settings`() {
        val username = name("adopt")
        val first = gameImportService.startImportJob(guest(username, from = "2024-01", to = "2024-03", colour = PlayerColor.WHITE), null)
        val second = gameImportService.startImportJob(guest(username, from = "2024-05", to = "2024-06", colour = PlayerColor.BLACK), null)

        assertEquals(false, first.adopted)
        assertTrue(second.adopted)
        assertEquals(first.job.id, second.job.id)
        assertEquals("2024-01", second.job.fromDate)
        assertEquals("2024-03", second.job.toDate)
        assertEquals("WHITE", second.job.playerColor)
        assertEquals(1, asyncJobRepository.findAll().count { it.username == username })
    }

    @Test
    fun `a signed-in user connected to the account adopts a guest job, and a guest adopts a user job`() {
        val username = name("mixed")
        val user = principal()
        val account = ownership.associate(user, AccountAssociationRequest("CHESS_COM", username)).account

        val guestJob = gameImportService.startImportJob(guest(username), null)
        val userStart = gameImportService.startImportJob(guest(username).copy(accountId = account.id), user)
        assertTrue(userStart.adopted)
        assertEquals(guestJob.job.id, userStart.job.id)

        // fail it, start as the user, then a guest request adopts the user's job
        guestJob.job.status = "FAILED"
        asyncJobRepository.saveAndFlush(guestJob.job)
        val userJob = gameImportService.startImportJob(guest(username).copy(accountId = account.id), user)
        assertEquals(false, userJob.adopted)
        val guestAdopt = gameImportService.startImportJob(guest(username), null)
        assertTrue(guestAdopt.adopted)
        assertEquals(userJob.job.id, guestAdopt.job.id)
    }

    @Test
    fun `an expired processing job is failed as interrupted and replaced`() {
        val username = name("stale")
        val first = gameImportService.startImportJob(guest(username), null).job
        markJobAbandoned(first.id)

        val second = gameImportService.startImportJob(guest(username), null)

        assertEquals(false, second.adopted)
        assertNotEquals(first.id, second.job.id)
        val old = asyncJobRepository.findById(first.id).orElseThrow()
        assertEquals("FAILED", old.status)
        assertEquals(ImportFailureReason.INTERRUPTED, old.failureReason)
    }

    @Test
    fun `reading a job is open to guests and connected users, and refused to unconnected users`() {
        val username = name("read")
        val owner = principal()
        val stranger = principal()
        val account = ownership.associate(owner, AccountAssociationRequest("CHESS_COM", username)).account
        val guestJob = gameImportService.startImportJob(guest(username), null).job

        ownership.authorizeJobRead(guestJob, null)
        ownership.authorizeJobRead(guestJob, owner)
        assertFailsWith<ForbiddenAccountException> { ownership.authorizeJobRead(guestJob, stranger) }
        // acting on a job keeps the stricter rule
        assertFailsWith<ForbiddenAccountException> { ownership.authorizeJob(guestJob, owner) }

        guestJob.status = "FAILED"
        asyncJobRepository.saveAndFlush(guestJob)
        val userJob = gameImportService.startImportJob(guest(username).copy(accountId = account.id), owner).job
        ownership.authorizeJobRead(userJob, null)
    }

    @Test
    fun `an unknown account and an invalid username keep their statuses`() {
        assertFailsWith<com.chessprobe.service.AccountNotFoundException> {
            gameImportService.startImportJob(guest("x").copy(accountId = UUID.randomUUID()), principal())
        }
        assertFailsWith<IllegalArgumentException> { gameImportService.startImportJob(guest("bad name!"), null) }
        verify(chessComClient, never()).playerExists(eq("bad name!"))
    }

    @Test
    fun `two concurrent starts for one account yield one job`() {
        val username = name("race")
        createTrackedTestAccount(username = username)
        val start = CountDownLatch(1)
        val pool = Executors.newFixedThreadPool(2)
        try {
            val futures =
                (1..2).map {
                    pool.submit(
                        Callable {
                            start.await(10, TimeUnit.SECONDS)
                            gameImportService.startImportJob(guest(username), null)
                        },
                    )
                }
            start.countDown()
            val starts = futures.map { it.get(30, TimeUnit.SECONDS) }
            assertEquals(1, starts.map { it.job.id }.toSet().size)
            assertEquals(1, starts.count { it.adopted })
        } finally {
            pool.shutdownNow()
        }
    }
}
