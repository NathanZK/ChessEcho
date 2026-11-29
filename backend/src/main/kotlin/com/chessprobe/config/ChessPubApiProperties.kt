package com.chessprobe.config

import org.springframework.boot.context.properties.ConfigurationProperties

/**
 * Chess.com PubAPI client settings, bound from `chess.pubapi.*` and read by `ChessComClient`.
 *
 * @property baseUrl API root used to build archive-list URLs; a trailing `/` is ignored.
 * @property userAgentUsername Chess.com username placed in the `User-Agent` header. Required: when
 *   blank (after trimming) the first request fails with [IllegalStateException].
 * @property contact Contact address placed in the `User-Agent` header. Required on the same terms as
 *   [userAgentUsername].
 * @property delayMs Pause in milliseconds after every request (requests are serialized across all
 *   import threads), to stay under the PubAPI rate limit. `0` or less disables the pause.
 * @property maxRetries Retries after the first attempt for a `429`, `502`, `503` or `504` response;
 *   other errors are rethrown immediately and a `404` yields `null`.
 * @property initialBackoffMs Backoff in milliseconds before the first retry; doubles on each further
 *   retry. Also the fallback when a `Retry-After` date is already in the past.
 * @property maxBackoffMs Upper bound in milliseconds on the exponential backoff. A parseable
 *   `Retry-After` header on a `429` is honored as given and is not capped.
 * @property connectTimeoutMs TCP connect timeout in milliseconds for each PubAPI request.
 * @property readTimeoutMs Socket read timeout in milliseconds for each PubAPI request.
 * @property lockWaitMs Longest a request waits, in milliseconds, for the process-wide Chess.com request
 *   lock before failing with `ResourceAccessException`.
 */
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
    var lockWaitMs: Long = 60000L,
)
