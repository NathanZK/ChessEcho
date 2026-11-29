package com.chessprobe.service

import com.chessprobe.config.ChessPubApiProperties
import com.sun.net.httpserver.HttpServer
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.assertThrows
import org.springframework.web.client.ResourceAccessException
import org.springframework.web.client.RestClient
import java.net.InetSocketAddress
import java.util.concurrent.CompletableFuture
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

class ChessComClientLocalServerTest {
    private lateinit var server: HttpServer
    private var serverPort: Int = 0
    private val capturedUserAgent = AtomicReference<String?>()

    @BeforeEach
    fun startLocalServer() {
        server = HttpServer.create(InetSocketAddress(0), 0)
        server.createContext("/test-endpoint") { exchange ->
            capturedUserAgent.set(exchange.requestHeaders.getFirst("User-Agent"))
            val responseBody = """{"status": "ok"}""".toByteArray()
            exchange.responseHeaders.set("Content-Type", "application/json")
            exchange.sendResponseHeaders(200, responseBody.size.toLong())
            exchange.responseBody.use { it.write(responseBody) }
        }
        server.createContext("/slow") { exchange ->
            Thread.sleep(SLOW_RESPONSE_MS)
            val responseBody = "{}".toByteArray()
            exchange.responseHeaders.set("Content-Type", "application/json")
            runCatching {
                exchange.sendResponseHeaders(200, responseBody.size.toLong())
                exchange.responseBody.use { it.write(responseBody) }
            }
        }
        server.executor = Executors.newCachedThreadPool()
        server.start()
        serverPort = server.address.port
    }

    @AfterEach
    fun stopLocalServer() {
        server.stop(0)
    }

    @Test
    fun `verify real outgoing User-Agent header over wire on local HTTP server`() {
        val properties =
            ChessPubApiProperties(
                userAgentUsername = "test-user",
                contact = "test@example.com",
                delayMs = 0L,
            )

        // Uses the exact production RestClient.builder() and ChessComClient
        val restClientBuilder = RestClient.builder()
        val chessComClient = ChessComClient(restClientBuilder, properties)

        val url = "http://localhost:$serverPort/test-endpoint"
        val response = chessComClient.getJson(url, Map::class.java)

        assertNotNull(response)
        val userAgent = capturedUserAgent.get()

        assertNotNull(userAgent, "User-Agent header was not captured by the local HTTP server")
        assertEquals(
            "ChessEcho/1.0 (username: test-user; contact: test@example.com)",
            userAgent,
        )
    }

    @Test
    fun `a stalled Chess-com response fails after the read timeout instead of hanging`() {
        val client = ChessComClient(RestClient.builder(), properties(readTimeoutMs = 200L))

        val started = System.nanoTime()
        assertThrows<ResourceAccessException> { client.getJson("http://localhost:$serverPort/slow", Map::class.java) }
        val elapsedMs = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - started)

        assertTrue(elapsedMs < SLOW_RESPONSE_MS, "request must time out (took ${elapsedMs}ms)")
    }

    @Test
    fun `a request does not wait on the global lock longer than the configured bound`() {
        val client = ChessComClient(RestClient.builder(), properties(readTimeoutMs = 10_000L, lockWaitMs = 200L))
        val slowRequest = CompletableFuture.runAsync { client.getJson("http://localhost:$serverPort/slow", Map::class.java) }
        Thread.sleep(200) // let the slow request take the lock

        val started = System.nanoTime()
        assertThrows<ResourceAccessException> { client.getJson("http://localhost:$serverPort/test-endpoint", Map::class.java) }
        val elapsedMs = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - started)

        assertTrue(elapsedMs < SLOW_RESPONSE_MS / 2, "lock wait must be bounded (took ${elapsedMs}ms)")
        assertTrue(!slowRequest.isDone, "the slow request was still holding the lock")
        slowRequest.get(10, TimeUnit.SECONDS)
    }

    private fun properties(
        readTimeoutMs: Long,
        lockWaitMs: Long = 60_000L,
    ) = ChessPubApiProperties(
        userAgentUsername = "test-user",
        contact = "test@example.com",
        delayMs = 0L,
        maxRetries = 0,
        connectTimeoutMs = 1_000L,
        readTimeoutMs = readTimeoutMs,
        lockWaitMs = lockWaitMs,
    )

    private companion object {
        const val SLOW_RESPONSE_MS = 3_000L
    }
}
