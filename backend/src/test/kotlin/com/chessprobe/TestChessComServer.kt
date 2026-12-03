package com.chessprobe

import com.sun.net.httpserver.HttpServer
import org.junit.platform.launcher.LauncherSession
import org.junit.platform.launcher.LauncherSessionListener
import java.net.InetAddress
import java.net.InetSocketAddress

/**
 * In-process stand-in for the Chess.com PubAPI, shared by the integration tests so that confirming a new account's
 * player never leaves the machine. Every name is a known player with no games, except names starting with
 * [UNKNOWN_PREFIX] (404) and [DOWN_PREFIX] (503).
 */
object TestChessComServer {
    const val UNKNOWN_PREFIX = "unknown-player-"
    const val DOWN_PREFIX = "chesscom-down-"

    private val server: HttpServer =
        HttpServer.create(InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0).apply {
            createContext("/pub/player/") { exchange ->
                val segments =
                    exchange.requestURI.path
                        .removePrefix("/pub/player/")
                        .split('/')
                val name = segments.first().lowercase()
                val (status, body) =
                    when {
                        name.startsWith(UNKNOWN_PREFIX) -> 404 to """{"code":0,"message":"not found"}"""
                        name.startsWith(DOWN_PREFIX) -> 503 to """{"message":"down"}"""
                        segments.size == 1 -> 200 to """{"username":"$name"}"""
                        segments.last() == "archives" -> 200 to """{"archives":[]}"""
                        else -> 404 to "{}"
                    }
                val bytes = body.toByteArray()
                exchange.responseHeaders.set("Content-Type", "application/json")
                exchange.sendResponseHeaders(status, bytes.size.toLong())
                exchange.responseBody.use { it.write(bytes) }
            }
            start()
        }

    /** Base URL of the stub, to use as `chess.pubapi.base-url`. */
    val baseUrl: String = "http://127.0.0.1:${server.address.port}"
}

/**
 * Points every Spring context in the test run at [TestChessComServer], before any context is built, by setting the
 * `chess.pubapi.base-url` system property once per test session. Registered in `META-INF/services`.
 */
class TestChessComServerSessionListener : LauncherSessionListener {
    override fun launcherSessionOpened(session: LauncherSession) {
        System.setProperty("chess.pubapi.base-url", TestChessComServer.baseUrl)
    }
}
