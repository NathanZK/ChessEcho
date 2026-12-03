package com.chessprobe.domain

/**
 * Why an import job failed, as a short stable code a client can turn into one plain sentence. Raw exception
 * text and internal codes are never exposed.
 */
enum class ImportFailureReason {
    /** Chess.com could not be reached, or answered with a server error after the client's retries. */
    CHESS_COM_UNREACHABLE,

    /** Chess.com rate-limited the import (429), or this service waited too long for its turn to call Chess.com. */
    CHESS_COM_BUSY,

    /** Chess.com no longer has a player of that name. */
    PLAYER_NOT_FOUND,

    /** The worker died mid-import and its job was reclaimed. */
    INTERRUPTED,

    /** Anything else. */
    INTERNAL,
}
