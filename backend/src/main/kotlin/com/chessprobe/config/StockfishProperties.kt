package com.chessprobe.config

import org.springframework.boot.context.properties.ConfigurationProperties

/**
 * Stockfish engine settings, bound from `chess.stockfish.*` and read by `StockfishService`.
 *
 * @property path Executable launched for each engine process; resolved on `PATH` when not absolute.
 * @property requireMock Test guard. When `true`, starting an engine throws [IllegalStateException]
 *   unless [path] contains `mock` or `test-double`, so tests cannot launch a real Stockfish.
 * @property buildId Optional name of the engine build (`STOCKFISH_BUILD_ID`). Stored analyses are tagged with
 *   the engine that produced them; when this is blank the tag is the SHA-256 of the binary. A distributor
 *   that signs the binary sets it, because signing changes the file's hash without changing the engine.
 */
@ConfigurationProperties(prefix = "chess.stockfish")
data class StockfishProperties(
    var path: String = "stockfish",
    var requireMock: Boolean = false,
    var buildId: String = "",
)
