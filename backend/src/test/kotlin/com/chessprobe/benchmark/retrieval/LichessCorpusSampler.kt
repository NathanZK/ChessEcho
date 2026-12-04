package com.chessprobe.benchmark.retrieval

import com.github.bhlangonijr.chesslib.Board
import com.github.bhlangonijr.chesslib.Piece
import com.github.bhlangonijr.chesslib.PieceType
import com.github.bhlangonijr.chesslib.Side
import com.github.bhlangonijr.chesslib.Square
import com.github.bhlangonijr.chesslib.move.MoveList
import java.io.FilterInputStream
import java.io.InputStream
import kotlin.random.Random

/** Game phase as `CorpusBuilder` (#721) classifies it. */
enum class GamePhase { OPENING, MIDDLEGAME, ENDGAME }

/** A sampled position: canonical FEN plus what balancing needs. Carries nothing else from the game. */
data class SampledPosition(
    val fen: String,
    val side: String,
    val phase: GamePhase,
    val ecoFamily: String,
)

/** Unique positions sampled from the start of a monthly file, and how much of the file it took. */
data class SamplePool(
    val positions: List<SampledPosition>,
    val gamesRead: Int,
    val qualifyingGames: Int,
    val gamesTaken: Int,
    val duplicatesMerged: Int,
    val parseFailures: Int,
    val excludedCount: Int,
    val decompressedBytesRead: Long,
)

/**
 * Streams a Lichess monthly PGN and samples positions the way `CorpusBuilder` (#721) does. Rule: a game qualifies when
 * its `Event` starts with `Rated Blitz` or `Rated Rapid`, both Elos are 1200..2000 and it starts from the initial
 * position; every [takeEvery]-th qualifying game is taken; in game i positions are sampled before plies at least
 * [MIN_PLY_SPACING] apart, starting at ply 1 (i even) or 2 (i odd); equal canonical FENs are merged; reading stops
 * once the pool holds the target. Only `ECO` is read besides the moves, so no player name can leave this class.
 */
object LichessCorpusSampler {
    const val MIN_PLY_SPACING = 9
    private const val MIN_ELO = 1200
    private const val MAX_ELO = 2000
    private val QUALIFYING_EVENTS = listOf("Rated Blitz", "Rated Rapid")
    private val HEADER = Regex("""^\[(\w+)\s+"(.*)"]$""")
    private val MATERIAL = mapOf(PieceType.QUEEN to 9, PieceType.ROOK to 5, PieceType.BISHOP to 3, PieceType.KNIGHT to 3)
    private val NOISE = Regex("""\{[^}]*}|\([^)]*\)|\$\d+|\d+\.(\.\.)?|1-0|0-1|1/2-1/2|\*""")

    fun collectPool(
        input: InputStream,
        takeEvery: Int,
        poolTarget: Int,
        exclude: Set<String> = emptySet(),
    ): SamplePool {
        require(takeEvery > 0 && poolTarget > 0) { "takeEvery and poolTarget must be positive" }
        val counter = CountingStream(input)
        val pool = LinkedHashMap<String, SampledPosition>()
        val excluded = mutableSetOf<String>()
        var gamesRead = 0
        var qualifying = 0
        var taken = 0
        var duplicates = 0
        var parseFailures = 0
        for ((headers, moveText) in games(counter)) {
            gamesRead++
            if (!qualifies(headers)) continue
            qualifying++
            if ((qualifying - 1) % takeEvery != 0) continue
            val sampled = sampleGame(moveText, headers["ECO"], gameIndex = taken)
            if (sampled == null) parseFailures++
            duplicates += merge(sampled.orEmpty(), pool, exclude, excluded)
            taken++
            if (pool.size >= poolTarget) break
        }
        return SamplePool(pool.values.toList(), gamesRead, qualifying, taken, duplicates, parseFailures, excluded.size, counter.count)
    }

    /** Adds [sampled] to [pool], diverting FENs in [exclude] to [excluded]; returns how many were already pooled. */
    private fun merge(
        sampled: List<SampledPosition>,
        pool: MutableMap<String, SampledPosition>,
        exclude: Set<String>,
        excluded: MutableSet<String>,
    ): Int =
        sampled.count { position ->
            if (position.fen in exclude) {
                excluded += position.fen
                false
            } else {
                pool.putIfAbsent(position.fen, position) != null
            }
        }

    /** 1-based plies before which a position is sampled in a game of [plyCount] plies. */
    fun samplePlies(
        plyCount: Int,
        gameIndex: Int,
    ): List<Int> {
        val startOffset = gameIndex % 2
        var last = -(MIN_PLY_SPACING + 1)
        return (1..plyCount).filter { ply ->
            (ply >= startOffset + 1 && ply - last >= MIN_PLY_SPACING).also { if (it) last = ply }
        }
    }

    /**
     * `CorpusBuilder.assembleCorpusA`: shuffle with [seed], then take positions while side (50/50 + 25), phase
     * (22.5 / 59 / 18.5 % + 100 / 150 / 100) and ECO family (14 %) quotas allow; top up with looser quotas
     * (side + 50, family 15 %, any phase) if short.
     */
    fun balance(
        pool: List<SampledPosition>,
        targetSize: Int,
        seed: Long,
    ): List<SampledPosition> {
        val shuffled = pool.shuffled(Random(seed))
        val selection = Selection(targetSize)
        shuffled.forEach { selection.offer(it, strict = true) }
        shuffled.forEach { selection.offer(it, strict = false) }
        return selection.selected
    }

    private class Selection(
        private val targetSize: Int,
    ) {
        val selected = mutableListOf<SampledPosition>()
        private val fens = mutableSetOf<String>()
        private val families = mutableMapOf<String, Int>()
        private val sides = mutableMapOf<String, Int>()
        private val phases = mutableMapOf<GamePhase, Int>()
        private val phaseTargets =
            mapOf(
                GamePhase.OPENING to (targetSize * 0.225).toInt() + 100,
                GamePhase.ENDGAME to (targetSize * 0.185).toInt() + 100,
                GamePhase.MIDDLEGAME to targetSize - (targetSize * 0.225).toInt() - (targetSize * 0.185).toInt() + 150,
            )

        fun offer(
            position: SampledPosition,
            strict: Boolean,
        ) {
            if (selected.size >= targetSize || position.fen in fens) return
            val familyCap = (targetSize * (if (strict) 0.14 else 0.15)).toInt()
            val sideCap = targetSize / 2 + (if (strict) 25 else 50)
            if (families.getOrDefault(position.ecoFamily, 0) >= familyCap) return
            if (sides.getOrDefault(position.side, 0) >= sideCap) return
            if (strict && phases.getOrDefault(position.phase, 0) >= phaseTargets.getValue(position.phase)) return
            selected += position
            fens += position.fen
            families.merge(position.ecoFamily, 1, Int::plus)
            sides.merge(position.side, 1, Int::plus)
            phases.merge(position.phase, 1, Int::plus)
        }
    }

    private fun qualifies(headers: Map<String, String>): Boolean {
        val event = headers["Event"].orEmpty()
        val whiteElo = headers["WhiteElo"]?.toIntOrNull() ?: return false
        val blackElo = headers["BlackElo"]?.toIntOrNull() ?: return false
        return QUALIFYING_EVENTS.any { event.startsWith(it) } &&
            whiteElo in MIN_ELO..MAX_ELO &&
            blackElo in MIN_ELO..MAX_ELO &&
            headers["SetUp"] != "1" &&
            headers["Variant"].let { it == null || it == "Standard" }
    }

    private fun sampleGame(
        moveText: String,
        eco: String?,
        gameIndex: Int,
    ): List<SampledPosition>? {
        val sans = NOISE.replace(moveText, " ").trim()
        if (sans.isEmpty()) return null
        val moves =
            runCatching { MoveList().apply { loadFromSan(sans) } }.getOrNull()
                ?: return null
        val plies = samplePlies(moves.size, gameIndex).toSet()
        val family =
            eco
                ?.trim()
                ?.uppercase()
                ?.takeIf { it.length >= 3 && it[0] in 'A'..'E' }
                ?.take(2) ?: "A0"
        val board = Board()
        val sampled = mutableListOf<SampledPosition>()
        for ((index, move) in moves.withIndex()) {
            // chesslib checks neither SAN nor isMoveLegal against the rules, so an illegal game is caught here and not sampled.
            if (move !in board.legalMoves()) return null
            val ply = index + 1
            if (ply in plies) {
                val side = if (board.sideToMove == Side.WHITE) "w" else "b"
                sampled += SampledPosition(canonicalFen(board), side, classifyPhase(board, ply), family)
            }
            board.doMove(move)
        }
        return sampled
    }

    /** First four FEN fields, with an en-passant square kept only when a legal capture uses it. */
    fun canonicalFen(board: Board): String {
        val fields = board.fen.split(" ")
        val ep = fields[3]
        val capturable =
            ep != "-" &&
                board.legalMoves().any { move ->
                    move.to == Square.valueOf(ep.uppercase()) &&
                        board.getPiece(move.from).pieceType == PieceType.PAWN &&
                        move.from.file != move.to.file
                }
        return "${fields[0]} ${fields[1]} ${fields[2]} ${if (capturable) ep else "-"}"
    }

    private fun classifyPhase(
        board: Board,
        ply: Int,
    ): GamePhase {
        if (ply <= 20) return GamePhase.OPENING
        val pieces =
            Square
                .values()
                .filter { it != Square.NONE }
                .map { board.getPiece(it) }
                .filter { it != Piece.NONE }

        fun material(side: Side) = pieces.filter { it.pieceSide == side }.sumOf { MATERIAL[it.pieceType] ?: 0 }
        val lowMaterial = material(Side.WHITE) <= 13 && material(Side.BLACK) <= 13
        return if (ply >= 45 || lowMaterial || pieces.size <= 10) GamePhase.ENDGAME else GamePhase.MIDDLEGAME
    }

    /** Games as (headers, move text), read lazily so the stream is consumed only as far as needed. */
    private fun games(input: InputStream): Sequence<Pair<Map<String, String>, String>> =
        sequence {
            val reader = input.bufferedReader()
            var headers = mutableMapOf<String, String>()
            val moveText = StringBuilder()
            while (true) {
                val line = reader.readLine()
                val header = line?.let { HEADER.matchEntire(it.trim()) }
                val gameEnds = line == null || (moveText.isNotEmpty() && (line.isBlank() || header != null))
                if (gameEnds && (headers.isNotEmpty() || moveText.isNotEmpty())) {
                    yield(headers to moveText.toString())
                    headers = mutableMapOf()
                    moveText.clear()
                }
                when {
                    line == null -> break
                    header != null -> headers[header.groupValues[1]] = header.groupValues[2]
                    line.isNotBlank() -> moveText.append(line).append(' ')
                }
            }
        }

    private class CountingStream(
        input: InputStream,
    ) : FilterInputStream(input) {
        var count = 0L

        override fun read(): Int = super.read().also { if (it >= 0) count++ }

        override fun read(
            b: ByteArray,
            off: Int,
            len: Int,
        ): Int = super.read(b, off, len).also { if (it > 0) count += it }
    }
}
