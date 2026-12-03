package com.chessprobe.service

import com.chessprobe.domain.AppUser
import com.chessprobe.domain.ChessAccount
import com.chessprobe.domain.Game
import com.chessprobe.domain.ImportedArchive
import com.chessprobe.domain.PlayerColor
import com.chessprobe.domain.TimeControl
import com.chessprobe.dto.ImportGamesRequest
import com.chessprobe.repository.GameRepository
import com.chessprobe.repository.ImportedArchiveRepository
import org.slf4j.LoggerFactory
import org.springframework.stereotype.Component
import org.springframework.transaction.support.TransactionTemplate
import java.time.Instant

/**
 * Counts for one imported Chess.com monthly archive.
 *
 * @property imported new games saved this run.
 * @property skipped eligible games not saved because they were already stored or repeated within the archive.
 * @property processed raw games returned by Chess.com for the month, before any filtering.
 * @property wasCapTruncated true when the remaining import cap stopped further eligible games from being saved.
 * @property found eligible games Chess.com returned for the month (requested time controls and player side), whether
 * newly saved, already stored, or left unsaved by the cap.
 */
data class ImportMonthResult(
    val imported: Int,
    val skipped: Int,
    val processed: Int,
    val wasCapTruncated: Boolean,
    val found: Int = 0,
)

/** Imports a single Chess.com monthly archive for an account and runs derived processing on the result. */
@Component
class MonthImportCoordinator(
    private val chessComClient: ChessComClient,
    private val gameRepository: GameRepository,
    private val importedArchiveRepository: ImportedArchiveRepository,
    private val derivedProcessingCoordinator: DerivedProcessingCoordinator,
    private val transactionTemplate: TransactionTemplate,
    private val gameOutcomeNormalizer: GameOutcomeNormalizer,
) {
    private val log = LoggerFactory.getLogger(javaClass)

    /**
     * Fetches [archiveUrl], saves the new games matching [request] (standard-rules chess, requested time controls,
     * and the player on the requested side), then parses positions and updates derived stats for them.
     *
     * At most [remainingCap] games are saved (`null` = no cap). An [ImportedArchive] row is recorded, and the games
     * linked to it, only when [isPastMonth] and the cap did not truncate the month, so the current or a partially
     * imported month is fetched again next time. A missing archive (404 or no body) returns all-zero counts.
     *
     * Network call (blocking, with retries) plus DB writes in their own transaction; derived processing runs after
     * that commit, so a derived failure propagates while the saved games stay persisted.
     */
    fun importMonth(
        account: ChessAccount,
        initiatingUser: AppUser?,
        archiveUrl: String,
        yearMonth: String,
        isPastMonth: Boolean,
        request: ImportGamesRequest,
        remainingCap: Int? = null,
    ): ImportMonthResult {
        log.debug("Fetching games from $archiveUrl")
        val rawGames =
            chessComClient.fetchMonthlyGames(archiveUrl)
                ?: return ImportMonthResult(0, 0, 0, false)

        val existingUrls = fetchExistingUrls(account, rawGames)
        val staging = stageGames(account, rawGames, existingUrls, request, remainingCap)

        val savedGamesAndArchive =
            persistGamesAndArchive(
                account = account,
                archiveUrl = archiveUrl,
                yearMonth = yearMonth,
                isPastMonth = isPastMonth,
                wasCapTruncated = staging.wasCapTruncated,
                filterCounts = staging.filterCounts,
                gamesToSave = staging.gamesToSave,
            )

        derivedProcessingCoordinator.processDerivedGames(
            account,
            initiatingUser,
            savedGamesAndArchive.first,
            savedGamesAndArchive.second,
        )

        return ImportMonthResult(
            staging.gamesToSave.size,
            staging.skipped,
            rawGames.size,
            staging.wasCapTruncated,
            staging.totalEligibleThisMonth,
        )
    }

    private fun fetchExistingUrls(
        account: ChessAccount,
        games: List<Map<String, Any>>,
    ): Set<String> {
        val allUrls = games.mapNotNull { it["url"] as? String }
        return transactionTemplate.execute {
            gameRepository.findPlatformGameIdsByChessAccountAndPlatformGameIdIn(account, allUrls).toSet()
        } ?: emptySet()
    }

    private data class StagedMonth(
        val gamesToSave: List<Game>,
        val skipped: Int,
        val totalEligibleThisMonth: Int,
        val wasCapTruncated: Boolean,
        val filterCounts: Map<String, Int>,
    )

    private fun stageGames(
        account: ChessAccount,
        games: List<Map<String, Any>>,
        existingUrls: Set<String>,
        request: ImportGamesRequest,
        remainingCap: Int?,
    ): StagedMonth {
        val username = request.username.ifBlank { account.username }
        val requestedTimeControls = request.timeControls.toSet()
        val requestedPlayerColor = request.playerColor ?: PlayerColor.BOTH

        val seenBatchUrls = mutableSetOf<String>()
        val gamesToSave = mutableListOf<Game>()
        var skipped = 0
        var wasCapTruncated = false
        var totalEligibleThisMonth = 0
        // Starts at zero for every requested key, so "fetched and found none" is recorded too.
        val filterCounts =
            ImportedArchive
                .filterKeys(request.timeControls, requestedPlayerColor)
                .associateWithTo(mutableMapOf()) { 0 }

        for (game in games) {
            val candidate = parseCandidateGame(account, game, username, requestedTimeControls, requestedPlayerColor) ?: continue

            if (!seenBatchUrls.add(candidate.platformGameId)) {
                skipped++
                continue
            }
            totalEligibleThisMonth++
            filterCounts.merge(filterKeyOf(candidate, username), 1, Int::plus)

            if (existingUrls.contains(candidate.platformGameId)) {
                skipped++
                continue
            }
            if (remainingCap != null && gamesToSave.size >= remainingCap) {
                wasCapTruncated = true
                continue
            }
            gamesToSave.add(candidate)
        }

        return StagedMonth(gamesToSave, skipped, totalEligibleThisMonth, wasCapTruncated, filterCounts)
    }

    private fun filterKeyOf(
        candidate: Game,
        username: String,
    ): String {
        val side = if (candidate.whiteUsername.equals(username, ignoreCase = true)) PlayerColor.WHITE else PlayerColor.BLACK
        // parseCandidateGame only returns games whose time control is known.
        return ImportedArchive.filterKey(requireNotNull(TimeControl.fromExternal(candidate.timeControl)), side)
    }

    private fun parseCandidateGame(
        account: ChessAccount,
        game: Map<String, Any>,
        username: String,
        requestedTimeControls: Set<TimeControl>,
        requestedPlayerColor: PlayerColor,
    ): Game? {
        val rules = game["rules"] as? String
        if (rules != null && !rules.equals("chess", ignoreCase = true)) return null

        val timeClass = game["time_class"] as? String
        val domainTimeControl = TimeControl.fromExternal(timeClass)
        if (domainTimeControl == null || !requestedTimeControls.contains(domainTimeControl)) return null

        val white = (game["white"] as? Map<*, *>)?.get("username") as? String ?: return null
        val black = (game["black"] as? Map<*, *>)?.get("username") as? String ?: return null
        if (!matchesPlayerColor(white, black, username, requestedPlayerColor)) return null

        val pgn = game["pgn"] as? String ?: return null
        val url = game["url"] as? String ?: return null
        val playedAtUnix = (game["end_time"] as? Number)?.toLong()
        val whiteResult = (game["white"] as? Map<*, *>)?.get("result") as? String

        return Game(
            chessAccount = account,
            platformGameId = url,
            pgn = pgn,
            timeControl = timeClass,
            playedAt = playedAtUnix?.let { Instant.ofEpochSecond(it) },
            result = whiteResult,
            whiteUsername = white,
            blackUsername = black,
        ).also { it.whiteOutcome = gameOutcomeNormalizer.normalize(it, PlayerColor.WHITE.name, username).outcome }
    }

    private fun matchesPlayerColor(
        white: String,
        black: String,
        username: String,
        requestedColor: PlayerColor,
    ): Boolean {
        val isPlayerWhite = white.equals(username, ignoreCase = true)
        val isPlayerBlack = black.equals(username, ignoreCase = true)
        return when (requestedColor) {
            PlayerColor.WHITE -> isPlayerWhite
            PlayerColor.BLACK -> isPlayerBlack
            PlayerColor.BOTH -> isPlayerWhite || isPlayerBlack
        }
    }

    private fun persistGamesAndArchive(
        account: ChessAccount,
        archiveUrl: String,
        yearMonth: String,
        isPastMonth: Boolean,
        wasCapTruncated: Boolean,
        filterCounts: Map<String, Int>,
        gamesToSave: List<Game>,
    ): Pair<List<Game>, ImportedArchive?> =
        transactionTemplate.execute {
            val archive =
                if (isPastMonth && !wasCapTruncated) {
                    recordArchive(account, archiveUrl, yearMonth, filterCounts, hasNewGames = gamesToSave.isNotEmpty())
                } else {
                    null
                }
            gamesToSave.forEach { it.importedArchive = archive }
            val savedGames = gameRepository.saveAll(gamesToSave)
            Pair(savedGames, archive)
        } ?: Pair(emptyList(), null)

    /** Adds this fetch's filters to the month's record; games added to it later must be derived again. */
    private fun recordArchive(
        account: ChessAccount,
        archiveUrl: String,
        yearMonth: String,
        filterCounts: Map<String, Int>,
        hasNewGames: Boolean,
    ): ImportedArchive {
        val existing =
            importedArchiveRepository.findByChessAccountAndArchiveUrl(account, archiveUrl)
                ?: return importedArchiveRepository.save(
                    ImportedArchive(
                        chessAccount = account,
                        archiveUrl = archiveUrl,
                        yearMonth = yearMonth,
                        filterCounts = filterCounts,
                    ),
                )
        existing.filterCounts = existing.filterCounts + filterCounts
        if (hasNewGames) derivedProcessingCoordinator.reopenDerivedProcessing(existing)
        return importedArchiveRepository.save(existing)
    }
}
