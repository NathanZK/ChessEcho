package com.chessprobe.config

import org.springframework.boot.context.properties.ConfigurationProperties

@ConfigurationProperties(prefix = "chess.pubapi")
data class ChessPubApiProperties(
    var baseUrl: String = "https://api.chess.com",
    var userAgentUsername: String = "",
    var contact: String = "",
    var delayMs: Long = 100L,
    var maxRetries: Int = 3,
    var initialBackoffMs: Long = 1000L,
    var maxBackoffMs: Long = 10000L,
    var connectTimeoutMs: Long = 5000L,
    var readTimeoutMs: Long = 30000L,
    // Longest a request waits for the global Chess.com serialization lock before failing.
    var lockWaitMs: Long = 60000L,
)
