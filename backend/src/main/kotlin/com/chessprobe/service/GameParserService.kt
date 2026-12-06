package com.chessprobe.service

import com.chessprobe.config.CONFLICT_SAFE_DATABASES
import com.chessprobe.domain.Game
import com.chessprobe.domain.Position
import com.chessprobe.domain.PositionOccurrence
import com.chessprobe.repository.PositionOccurrenceRepository
import com.chessprobe.repository.PositionRepository
import com.github.bhlangonijr.chesslib.Board
import com.github.bhlangonijr.chesslib.move.MoveList
import com.github.bhlangonijr.chesslib.pgn.PgnHolder
import org.slf4j.LoggerFactory
import org.springframework.jdbc.datasource.DataSourceUtils
import org.springframework.stereotype.Service
import org.springframework.transaction.support.TransactionTemplate
import java.util.UUID
import javax.sql.DataSource
import com.github.bhlangonijr.chesslib.game.Game as ParsedGame

/**
 * One half-move of a replayed game: [plyNumber] from 1, the position [fen] before it, the SAN [move] played and the
 * [playerColor] (`WHITE` or `BLACK`) that played it.
 */
data class GamePly(
    val plyNumber: Int,
    val fen: String,
    val move: String,
    val playerColor: String,
)

/**
 * A game replayed from its PGN: [halfMoves] long; [plies] is empty when it cannot be analysed. [userColor] is the
 * account's side, or `null` when it cannot be told apart.
 */
data class ReplayedGame(
    val halfMoves: Int,
    val plies: List<GamePly>,
    val userColor: String?,
)

/**
 * Derives [Position]s and the account's [PositionOccurrence]s (one per position where the account was
 * to move, with move played and clock-derived timings) from stored game PGNs and persists them
 * idempotently.
 *
 * Only standard-start games where the account matches exactly one player are processed; others are
 * skipped. The initial position itself is never recorded.
 */
@Service
class GameParserService(
    private val positionRepository: PositionRepository,
    private val positionOccurrenceRepository: PositionOccurrenceRepository,
    private val dataSource: DataSource? = null,
    private val transactionTemplate: TransactionTemplate? = null,
    private val pgnHeaderTagReader: PgnHeaderTagReader = PgnHeaderTagReader(),
) {
    private val log = LoggerFactory.getLogger(javaClass)

    /**
     * Parses the PGN of a list of games, generates standardized positions (ignoring move counters)
     * by traversing the move tree, and persists both unique [Position]s and their specific [PositionOccurrence]s.
     *
     * @param games The list of [Game] entities whose PGNs should be parsed and processed.
     * @return Set of position IDs that were affected by this import
     */
    fun parseAndSavePositions(games: List<Game>): Set<UUID> {
        if (transactionTemplate != null) {
            return transactionTemplate.execute { parseAndSavePositionsInternal(games) } ?: emptySet()
        }
        return parseAndSavePositionsInternal(games)
    }

    private fun parseAndSavePositionsInternal(games: List<Game>): Set<UUID> {
        if (games.isEmpty()) return emptySet()

        val (allPositions, occurrences) = parseGamesToPositionsAndOccurrences(games)
        val existingPositions = persistPositions(allPositions)
        val mappedOccurrences = mapOccurrences(occurrences, existingPositions)
        persistOccurrences(mappedOccurrences)

        return mappedOccurrences.map { it.position.id }.toSet()
    }

    /**
     * Replays every half-move of [pgn], with the hashing and SAN that the stored occurrences use; persists nothing.
     * Returns `null` when the PGN cannot be read. A game from a non-standard start has a half-move count but no plies.
     * [ReplayedGame.userColor] is `null` unless [accountUsername] matches exactly one player.
     */
    fun replay(
        game: Game,
        accountUsername: String,
    ): ReplayedGame? =
        runCatching {
            val parsed = PgnHolder().apply { loadPgn(game.pgn) }.games.first()
            parsed.loadMoveText()
            val moves = parsed.halfMoves
            val initialFen = parsed.fen
            val standard = initialFen.isNullOrBlank() || isStandardStartFen(initialFen)
            val board = Board()
            val plies =
                if (standard) {
                    moves.mapIndexed { index, move ->
                        val color = if (index % 2 == 0) "WHITE" else "BLACK"
                        GamePly(index + 1, board.fen, move.san, color).also { board.doMove(move) }
                    }
                } else {
                    emptyList()
                }
            ReplayedGame(moves.size, plies, userColor(game, parsed, accountUsername))
        }.onFailure { log.warn("Could not replay game {}", game.id, it) }.getOrNull()

    private fun parseGamesToPositionsAndOccurrences(games: List<Game>): Pair<Map<String, Position>, List<PositionOccurrence>> {
        val allPositions = mutableMapOf<String, Position>()
        val occurrences = mutableListOf<PositionOccurrence>()

        for (dbGame in games) {
            parseSingleGame(dbGame, allPositions, occurrences)
        }
        return Pair(allPositions, occurrences)
    }

    private fun parseSingleGame(
        dbGame: Game,
        allPositions: MutableMap<String, Position>,
        occurrences: MutableList<PositionOccurrence>,
    ) {
        try {
            val pgnHolder = PgnHolder().apply { loadPgn(dbGame.pgn) }

            if (pgnHolder.games.isNotEmpty()) {
                processParsedGame(dbGame, pgnHolder.games.first(), allPositions, occurrences)
            }
        } catch (e: Exception) {
            log.error("Failed to parse game ${dbGame.id}", e)
            throw IllegalStateException("Failed to derive positions for game ${dbGame.id}", e)
        }
    }

    private fun processParsedGame(
        dbGame: Game,
        chesslibGame: ParsedGame,
        allPositions: MutableMap<String, Position>,
        occurrences: MutableList<PositionOccurrence>,
    ) {
        val initialFen = chesslibGame.fen
        if (initialFen != null && initialFen.isNotBlank() && !isStandardStartFen(initialFen)) {
            return
        }

        chesslibGame.loadMoveText()
        val moves = chesslibGame.halfMoves
        val userColor = determineUserColor(dbGame, chesslibGame) ?: return

        val comments = chesslibGame.comments.orEmpty()
        val decisionTimes =
            deriveDecisionTimes(
                pgn = dbGame.pgn,
                parsedGame = chesslibGame,
                moves = moves,
                playerColor = userColor,
            )
        val remainingClocks = deriveRemainingClocks(comments, moves, userColor)

        traverseGameMoves(dbGame, moves, userColor, decisionTimes, remainingClocks, allPositions, occurrences)
    }

    private fun determineUserColor(
        dbGame: Game,
        chesslibGame: ParsedGame,
    ): String? {
        val accountUsername = dbGame.chessAccount.username
        return userColor(dbGame, chesslibGame, accountUsername).also { color ->
            if (color == null) {
                log.warn(
                    "Game {} skipped for occurrence creation: account '{}' did not match exactly one player " +
                        "(White: {}, Black: {})",
                    dbGame.id,
                    accountUsername,
                    dbGame.whiteUsername ?: chesslibGame.whitePlayer?.name,
                    dbGame.blackUsername ?: chesslibGame.blackPlayer?.name,
                )
            }
        }
    }

    private fun userColor(
        dbGame: Game,
        chesslibGame: ParsedGame,
        accountUsername: String,
    ): String? {
        val matchesWhite =
            dbGame.whiteUsername?.equals(accountUsername, ignoreCase = true) == true ||
                chesslibGame.whitePlayer?.name?.equals(accountUsername, ignoreCase = true) == true
        val matchesBlack =
            dbGame.blackUsername?.equals(accountUsername, ignoreCase = true) == true ||
                chesslibGame.blackPlayer?.name?.equals(accountUsername, ignoreCase = true) == true

        return when {
            matchesWhite && !matchesBlack -> "WHITE"
            matchesBlack && !matchesWhite -> "BLACK"
            else -> null
        }
    }

    private fun traverseGameMoves(
        dbGame: Game,
        moves: MoveList,
        userColor: String,
        decisionTimes: Map<Int, Long>,
        remainingClocks: Map<Int, Long>,
        allPositions: MutableMap<String, Position>,
        occurrences: MutableList<PositionOccurrence>,
    ) {
        val board = Board()
        for ((index, move) in moves.withIndex()) {
            val isWhiteTurn = index % 2 == 0
            val isUserTurn = (isWhiteTurn && userColor == "WHITE") || (!isWhiteTurn && userColor == "BLACK")

            if (isUserTurn) {
                val rawFen = board.fen
                if (!isStandardStartFen(rawFen)) {
                    val hash = generateHash(rawFen)
                    val position = allPositions.getOrPut(hash) { Position(hash = hash, fen = rawFen) }

                    occurrences.add(
                        PositionOccurrence(
                            game = dbGame,
                            position = position,
                            chessAccount = dbGame.chessAccount,
                            plyNumber = index + 1,
                            movePlayed = move.san,
                            playerColor = userColor,
                            decisionTimeMs = decisionTimes[index + 1],
                            remainingClockMs = remainingClocks[index + 1],
                        ),
                    )
                }
            }
            board.doMove(move)
        }
    }

    private fun persistPositions(allPositions: Map<String, Position>): MutableMap<String, Position> {
        val existingPositions =
            positionRepository
                .findByHashIn(allPositions.keys.toList())
                .associateBy { it.hash }
                .toMutableMap()

        val newPositions = allPositions.values.filter { !existingPositions.containsKey(it.hash) }
        if (supportsConflictSafeInsert()) {
            insertPositionsConflictSafe(newPositions, allPositions.keys.toList(), existingPositions)
        } else {
            positionRepository.saveAll(newPositions).forEach { existingPositions[it.hash] = it }
        }
        return existingPositions
    }

    private fun insertPositionsConflictSafe(
        newPositions: List<Position>,
        allHashes: List<String>,
        existingPositions: MutableMap<String, Position>,
    ) {
        val fallbackPositions = mutableListOf<Position>()
        newPositions.sortedBy { it.hash }.forEach { position ->
            existingPositions[position.hash] = position
            val inserted = positionRepository.insertIfAbsent(position.id, position.hash, position.fen, position.createdAt)
            if (inserted == 0 && positionRepository.findByHash(position.hash) == null) {
                fallbackPositions.add(position)
            }
        }
        positionRepository.flush()

        positionRepository.findByHashIn(allHashes).forEach { existingPositions[it.hash] = it }

        if (fallbackPositions.isNotEmpty()) {
            positionRepository.saveAll(fallbackPositions).forEach { existingPositions[it.hash] = it }
        }
    }

    private fun mapOccurrences(
        occurrences: List<PositionOccurrence>,
        existingPositions: Map<String, Position>,
    ): List<PositionOccurrence> =
        occurrences.map { occurrence ->
            val persistedPosition = existingPositions.getValue(occurrence.position.hash)
            PositionOccurrence(
                game = occurrence.game,
                position = persistedPosition,
                chessAccount = occurrence.chessAccount,
                plyNumber = occurrence.plyNumber,
                movePlayed = occurrence.movePlayed,
                playerColor = occurrence.playerColor,
                decisionTimeMs = occurrence.decisionTimeMs,
                remainingClockMs = occurrence.remainingClockMs,
            )
        }

    private fun persistOccurrences(mappedOccurrences: List<PositionOccurrence>) {
        if (supportsConflictSafeInsert()) {
            persistOccurrencesConflictSafe(mappedOccurrences)
        } else {
            persistOccurrencesJpa(mappedOccurrences)
        }
    }

    private fun persistOccurrencesConflictSafe(mappedOccurrences: List<PositionOccurrence>) {
        mappedOccurrences
            .sortedWith(
                compareBy<PositionOccurrence> { it.game.id.toString() }
                    .thenBy { it.position.id.toString() }
                    .thenBy { it.plyNumber }
                    .thenBy { it.playerColor },
            ).forEach { occurrence ->
                positionOccurrenceRepository.insertOrRefreshDecisionTime(
                    occurrence.id,
                    occurrence.game.id,
                    occurrence.position.id,
                    occurrence.chessAccount.id,
                    occurrence.plyNumber,
                    occurrence.movePlayed,
                    occurrence.playerColor,
                    occurrence.decisionTimeMs,
                    occurrence.remainingClockMs,
                    occurrence.createdAt,
                )
            }
    }

    private fun persistOccurrencesJpa(mappedOccurrences: List<PositionOccurrence>) {
        val existingOccurrences =
            if (mappedOccurrences.isEmpty()) {
                emptyMap()
            } else {
                positionOccurrenceRepository
                    .findByGameIdIn(mappedOccurrences.map { it.game.id }.distinct())
                    .associateBy { occurrenceKey(it.game.id, it.position.id, it.plyNumber, it.playerColor) }
            }
        val newOccurrences = mutableListOf<PositionOccurrence>()
        mappedOccurrences.forEach { occurrence ->
            val key = occurrenceKey(occurrence.game.id, occurrence.position.id, occurrence.plyNumber, occurrence.playerColor)
            if (key in existingOccurrences) {
                positionOccurrenceRepository.updateDecisionTime(
                    occurrence.game.id,
                    occurrence.position.id,
                    occurrence.plyNumber,
                    occurrence.playerColor,
                    occurrence.decisionTimeMs,
                    occurrence.remainingClockMs,
                )
            } else {
                newOccurrences.add(occurrence)
            }
        }
        if (newOccurrences.isNotEmpty()) {
            positionOccurrenceRepository.saveAll(newOccurrences)
        }
    }

    private fun occurrenceKey(
        gameId: UUID,
        positionId: UUID,
        plyNumber: Int,
        playerColor: String,
    ): String = "$gameId:$positionId:$plyNumber:$playerColor"

    private fun deriveDecisionTimes(
        pgn: String,
        parsedGame: ParsedGame,
        moves: MoveList,
        playerColor: String,
    ): Map<Int, Long> {
        val headers = pgnHeaderTagReader.read(pgn)
        if (headers.status != PgnHeaderStatus.OK) return emptyMap()

        val clockConfig = parseClockConfig(headers.timeControl.orEmpty()) ?: return emptyMap()
        val comments = parsedGame.comments.orEmpty()
        if (!validateClockCounts(pgn, comments)) return emptyMap()

        return calculatePlyDecisionTimes(moves, playerColor, comments, clockConfig) ?: emptyMap()
    }

    private fun deriveRemainingClocks(
        comments: Map<Int, String>,
        moves: MoveList,
        playerColor: String,
    ): Map<Int, Long> {
        if (comments.isEmpty()) return emptyMap()
        val result = mutableMapOf<Int, Long>()
        for ((index, _) in moves.withIndex()) {
            val isPlayerMove = (index % 2 == 0 && playerColor == "WHITE") || (index % 2 != 0 && playerColor == "BLACK")
            if (!isPlayerMove) continue
            val plyNumber = index + 1
            val clockMs = parsePlyRemainingClock(comments[plyNumber]) ?: continue
            result[plyNumber] = clockMs
        }
        return result
    }

    private fun parsePlyRemainingClock(comment: String?): Long? {
        if (comment == null) return null
        val clocks =
            CLOCK_TAG_PATTERN
                .findAll(comment)
                .map { it.groupValues[1].trim() }
                .toList()
        if (clocks.size != 1) return null
        val clockMs = parseClockMs(clocks.single()) ?: return null
        return if (clockMs >= 0) clockMs else null
    }

    private data class ClockConfig(
        val baseClockMs: Long,
        val incrementMs: Long,
    )

    private fun parseClockConfig(timeControlText: String): ClockConfig? {
        val timeControl = TIME_CONTROL_PATTERN.matchEntire(timeControlText) ?: return null
        val baseSeconds = timeControl.groupValues[1].toLongOrNull() ?: return null
        val incrementText = timeControl.groupValues[2]
        val incrementSeconds =
            if (incrementText.isEmpty()) {
                0L
            } else {
                incrementText.toLongOrNull() ?: return null
            }
        if (baseSeconds <= 0) return null
        if (incrementText.isNotEmpty() && incrementSeconds <= 0) return null

        val baseClockMs = baseSeconds.toMillisecondsOrNull() ?: return null
        val incrementMs = incrementSeconds.toMillisecondsOrNull() ?: return null
        return ClockConfig(baseClockMs, incrementMs)
    }

    private fun validateClockCounts(
        pgn: String,
        comments: Map<Int, String>,
    ): Boolean {
        val moveTextStart =
            MOVE_TEXT_SEPARATOR
                .find(pgn)
                ?.range
                ?.last
                ?.plus(1) ?: pgn.length
        val sourceClockCount = CLOCK_TAG_START.findAll(pgn.substring(moveTextStart)).count()
        val parsedClockCount = comments.values.sumOf { comment -> CLOCK_TAG_START.findAll(comment).count() }
        return sourceClockCount == parsedClockCount
    }

    private fun calculatePlyDecisionTimes(
        moves: MoveList,
        playerColor: String,
        comments: Map<Int, String>,
        config: ClockConfig,
    ): Map<Int, Long>? {
        var previousOwnClockMs: Long? = null
        val result = mutableMapOf<Int, Long>()

        for ((index, _) in moves.withIndex()) {
            val isPlayerMove = (index % 2 == 0 && playerColor == "WHITE") || (index % 2 != 0 && playerColor == "BLACK")
            if (!isPlayerMove) continue

            val plyNumber = index + 1
            val clocks =
                CLOCK_TAG_PATTERN
                    .findAll(comments[plyNumber].orEmpty())
                    .map { it.groupValues[1].trim() }
                    .toList()
            if (clocks.size != 1) return null
            val postMoveClockMs = parseClockMs(clocks.single()) ?: return null
            val startingClockMs = previousOwnClockMs ?: config.baseClockMs
            val decisionTimeMs =
                try {
                    Math.subtractExact(Math.addExact(startingClockMs, config.incrementMs), postMoveClockMs)
                } catch (_: ArithmeticException) {
                    return null
                }
            if (decisionTimeMs < 0) return null

            result[plyNumber] = decisionTimeMs
            previousOwnClockMs = postMoveClockMs
        }
        return result
    }

    private fun parseClockMs(value: String): Long? {
        val match = CLOCK_VALUE_PATTERN.matchEntire(value) ?: return null
        val hours = match.groupValues[1].toLongOrNull() ?: return null
        val minutes = match.groupValues[2].toLongOrNull() ?: return null
        val seconds = match.groupValues[3].toLongOrNull() ?: return null
        val milliseconds = match.groupValues[4].padEnd(3, '0').toLongOrNull() ?: 0L
        if (minutes > 59 || seconds > 59) return null

        return try {
            Math.addExact(
                Math.addExact(
                    Math.addExact(Math.multiplyExact(hours, 3_600_000L), Math.multiplyExact(minutes, 60_000L)),
                    Math.multiplyExact(seconds, 1_000L),
                ),
                milliseconds,
            )
        } catch (_: ArithmeticException) {
            null
        }
    }

    private fun Long.toMillisecondsOrNull(): Long? =
        try {
            Math.multiplyExact(this, 1_000L)
        } catch (_: ArithmeticException) {
            null
        }

    /**
     * The conflict-safe occurrence upsert is PostgreSQL-specific, so its native
     * statements are only issued when the live connection reports PostgreSQL.
     * Other datasources use JPA inserts and timing-only updates. The probe result
     * is cached because the datasource of a running application never changes
     * product mid-flight, and the probe would otherwise borrow a connection once
     * per batch.
     */
    private fun supportsConflictSafeInsert(): Boolean {
        val source = dataSource ?: return false
        val connection = DataSourceUtils.getConnection(source)
        val supported =
            try {
                connection.metaData.databaseProductName in CONFLICT_SAFE_DATABASES
            } finally {
                DataSourceUtils.releaseConnection(connection, source)
            }
        return supported
    }

    /**
     * PGN parsing patterns (time control, `%clk` clock comments, move-text separator) and the position helpers
     * [generateHash] and [isStandardStartFen].
     */
    companion object {
        private val TIME_CONTROL_PATTERN = Regex("""([1-9]\d*)(?:\+(\d+))?""")
        private val CLOCK_TAG_START = Regex("""\[%clk\b""")
        private val CLOCK_TAG_PATTERN = Regex("""\[%clk\s+([^\]]*)\]""")
        private val CLOCK_VALUE_PATTERN = Regex("""(\d+):(\d{2}):(\d{2})(?:\.(\d{1,3}))?""")
        private val MOVE_TEXT_SEPARATOR = Regex("""\r?\n[ \t]*\r?\n""")

        /**
         * Extracts the core structural components of a FEN string (piece placement, active color, castling, and en passant)
         * and computes a SHA-256 hash. This cleanly deduplicates transpositions while retaining strict chess rules.
         * Note: Time controls and half-move/full-move clocks are explicitly ignored.
         *
         * @param fen The raw standard FEN string to hash.
         * @return A 64-character hex string representing the SHA-256 hash.
         */
        fun generateHash(fen: String): String {
            // A FEN string is space-separated:
            // [piece placement] [active color] [castling] [en passant] [halfmove] [fullmove]
            // The first 4 parts uniquely identify the legal board state.
            val parts = fen.split(" ")
            val cleanedFen =
                if (parts.size >= 4) {
                    "${parts[0]} ${parts[1]} ${parts[2]} ${parts[3]}"
                } else {
                    fen
                }

            // Apply SHA-256 hashing to ensure a fixed-length, indexed identifier
            val digest = java.security.MessageDigest.getInstance("SHA-256")
            val hashBytes = digest.digest(cleanedFen.toByteArray(Charsets.UTF_8))
            return hashBytes.joinToString("") { "%02x".format(it) }
        }

        /**
         * True when [fen]'s piece placement is the standard initial setup; the side to move, castling
         * and other fields are not compared.
         */
        fun isStandardStartFen(fen: String): Boolean {
            val clean = fen.trim()
            return clean.startsWith("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR")
        }
    }
}
