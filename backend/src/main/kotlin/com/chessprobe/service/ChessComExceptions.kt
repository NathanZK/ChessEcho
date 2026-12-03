package com.chessprobe.service

/**
 * Chess.com has no player with the requested username; mapped to HTTP 404 `PLAYER_NOT_FOUND`.
 *
 * @property username the name that was looked up.
 */
class PlayerNotFoundException(
    val username: String,
) : RuntimeException("Chess.com has no player called $username")

/**
 * Chess.com could not be reached, or kept answering 429 or 5xx after the client's retries; mapped to HTTP 503
 * `CHESS_COM_UNAVAILABLE`. Never means the player does not exist.
 */
class ChessComUnavailableException(
    cause: Throwable,
) : RuntimeException("Chess.com is unavailable", cause)

/** The shared Chess.com request lock could not be acquired in time: this service is the bottleneck, not Chess.com. */
class ChessComBusyException(
    message: String,
) : RuntimeException(message)
