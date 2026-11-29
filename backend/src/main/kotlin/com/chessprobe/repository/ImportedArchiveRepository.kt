package com.chessprobe.repository

import com.chessprobe.domain.ChessAccount
import com.chessprobe.domain.ImportedArchive
import org.springframework.data.jpa.repository.JpaRepository
import org.springframework.stereotype.Repository
import java.util.UUID

/** Persistence for [ImportedArchive]s, used to detect monthly archives that were already fetched for an account. */
@Repository
interface ImportedArchiveRepository : JpaRepository<ImportedArchive, UUID> {
    /** Every archive already imported for [chessAccount], in no defined order. */
    fun findByChessAccount(chessAccount: ChessAccount): List<ImportedArchive>

    /** Whether the monthly archive at [archiveUrl] was already imported for [chessAccount]. */
    fun existsByChessAccountAndArchiveUrl(
        chessAccount: ChessAccount,
        archiveUrl: String,
    ): Boolean

    /** The archive record for [chessAccount] and [archiveUrl] (unique by schema), or `null` if not yet imported. */
    fun findByChessAccountAndArchiveUrl(
        chessAccount: ChessAccount,
        archiveUrl: String,
    ): ImportedArchive?
}
