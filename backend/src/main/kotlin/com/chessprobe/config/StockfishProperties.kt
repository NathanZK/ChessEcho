package com.chessprobe.config

import org.springframework.boot.context.properties.ConfigurationProperties

/**
 * Stockfish engine settings, bound from `chess.stockfish.*` and read by `StockfishService`.
 *
 * @property path Executable launched for each engine process; resolved on `PATH` when not absolute.
 * @property requireMock Test guard. When `true`, starting an engine throws [IllegalStateException]
 *   unless [path] contains `mock` or `test-double`, so tests cannot launch a real Stockfish.
 */
@ConfigurationProperties(prefix = "chess.stockfish")
data class StockfishProperties(
    var path: String = "stockfish",
    var requireMock: Boolean = false,
)
