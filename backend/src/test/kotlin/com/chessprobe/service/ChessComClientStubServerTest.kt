package com.chessprobe.service

import com.chessprobe.TestChessComServer
import com.chessprobe.config.ChessPubApiProperties
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.assertThrows
import org.springframework.web.client.RestClient
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/** The real [ChessComClient] against a real HTTP server, for the player lookup's answers. */
class ChessComClientStubServerTest {
    private val client =
        ChessComClient(
            RestClient.builder(),
            ChessPubApiProperties(
                baseUrl = TestChessComServer.baseUrl,
                userAgentUsername = "test",
                contact = "test@example.com",
                delayMs = 0L,
                maxRetries = 1,
                initialBackoffMs = 1L,
                maxBackoffMs = 2L,
            ),
        )

    @Test
    fun `a known player exists, in any case`() {
        assertTrue(client.playerExists("Hikaru"))
    }

    @Test
    fun `an unknown player does not exist`() {
        assertEquals(false, client.playerExists("${TestChessComServer.UNKNOWN_PREFIX}x"))
    }

    @Test
    fun `a server that keeps answering 503 is reported unavailable, not as no such player`() {
        assertThrows<ChessComUnavailableException> { client.playerExists("${TestChessComServer.DOWN_PREFIX}x") }
    }
}
