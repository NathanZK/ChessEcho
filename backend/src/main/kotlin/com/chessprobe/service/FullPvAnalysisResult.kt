package com.chessprobe.service

import java.io.BufferedReader

/**
 * The principal variation from a single-line (MultiPV 1) Stockfish search; `FullPvAnalysisResult(0,
 * emptyList())` means no PV was produced.
 *
 * @property achievedDepth search depth of the reported line; 0 when nothing was parsed.
 * @property moves the full, untruncated PV in UCI notation, starting with the best move.
 * @property evalCentipawns score in centipawns from the side to move's perspective; null for a mate
 * score or when no score was reported.
 * @property isMate true when the engine reported a forced mate.
 * @property mateDepth signed mate distance in moves from the side to move's perspective (positive: it
 * mates); null unless [isMate].
 */
data class FullPvAnalysisResult(
    val achievedDepth: Int,
    val moves: List<String>,
    val evalCentipawns: Int? = null,
    val isMate: Boolean = false,
    val mateDepth: Int? = null,
)

/**
 * Stateless parser that turns Stockfish UCI output into a [FullPvAnalysisResult] for the MultiPV-1 line only.
 *
 * Thread-safe; it holds no state and never starts or talks to an engine itself.
 */
object FullPvParser {
    /**
     * Reads UCI `info` lines from [reader] up to `bestmove` (or end of stream) and returns the last
     * MultiPV-1 line seen, so the deepest completed iteration wins. Blocks on [reader].
     */
    fun parseFullPvOutput(reader: BufferedReader): FullPvAnalysisResult {
        var result = FullPvAnalysisResult(0, emptyList())
        while (true) {
            val line = reader.readLine() ?: break
            if (line.startsWith("bestmove")) break
            extractFullPvLine(line)?.let { result = it }
        }
        return result
    }

    /** Parses one UCI `info ... pv ...` line; null when it has no PV or is not the MultiPV-1 line. */
    fun extractFullPvLine(line: String): FullPvAnalysisResult? {
        val parsed = StockfishService.parsePvUpdate(line) ?: return null
        if (parsed.rank != 1) return null

        val score = StockfishService.parseEngineScore(line, invert = false)
        return FullPvAnalysisResult(parsed.achievedDepth, parsed.moves, score?.cp, score?.mate != null, score?.mate)
    }
}
