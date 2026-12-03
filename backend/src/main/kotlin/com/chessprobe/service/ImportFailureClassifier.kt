package com.chessprobe.service

import com.chessprobe.domain.ImportFailureReason
import org.springframework.web.client.ResourceAccessException
import org.springframework.web.client.RestClientResponseException

/** Classifies a failure raised while an import job ran into the code the client sees; the text is never exposed. */
internal fun importFailureReasonOf(ex: Throwable): ImportFailureReason =
    when {
        ex is PlayerNotFoundException -> ImportFailureReason.PLAYER_NOT_FOUND
        ex is ChessComBusyException -> ImportFailureReason.CHESS_COM_BUSY
        ex is RestClientResponseException && ex.statusCode.value() == 429 -> ImportFailureReason.CHESS_COM_BUSY
        ex is RestClientResponseException && ex.statusCode.is5xxServerError -> ImportFailureReason.CHESS_COM_UNREACHABLE
        ex is ResourceAccessException -> ImportFailureReason.CHESS_COM_UNREACHABLE
        else -> ImportFailureReason.INTERNAL
    }
