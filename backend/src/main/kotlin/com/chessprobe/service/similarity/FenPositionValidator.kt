package com.chessprobe.service.similarity

import com.chessprobe.service.GameParserService
import com.chessprobe.similarity.PositionDocument
import com.github.bhlangonijr.chesslib.Board
import com.github.bhlangonijr.chesslib.Piece
import com.github.bhlangonijr.chesslib.PieceType
import com.github.bhlangonijr.chesslib.Rank
import com.github.bhlangonijr.chesslib.Side
import com.github.bhlangonijr.chesslib.Square
import org.springframework.stereotype.Component

/**
 * Guards similarity queries against malformed or non-orthodox FEN input before any search runs.
 */
@Component
class FenPositionValidator {
    /**
     * The hash of a user-supplied [fen] after [validateOrthodoxFen]: the key of `position.hash`, so move counters do
     * not matter and a typed-in position matches the stored one.
     */
    fun positionHash(fen: String): String = GameParserService.generateHash(PositionDocument.canonicalizeFen(validateOrthodoxFen(fen)))

    /**
     * Returns [fen] trimmed when it is a loadable standard-chess FEN, otherwise throws.
     *
     * Requires at least the placement, active-color, castling and en-passant fields (move counters are
     * optional), an active color of `w` or `b`, and exactly 8 ranks.
     *
     * @throws IllegalArgumentException when any check fails or chesslib cannot load the position.
     */
    fun validateOrthodoxFen(fen: String): String {
        // A line break inside a FEN would let it smuggle extra UCI commands to Stockfish (#862).
        if (fen.contains('\n') || fen.contains('\r')) {
            throw IllegalArgumentException("Invalid FEN position: line breaks are not allowed")
        }
        val trimmed = fen.trim()
        val fields = trimmed.split("\\s+".toRegex())
        if (fields.size < 4) {
            throw IllegalArgumentException("Invalid FEN position: $fen (expected at least 4 fields)")
        }

        val board = Board()
        try {
            board.loadFromFen(trimmed)
        } catch (_: Exception) {
            throw IllegalArgumentException("Invalid FEN position: $fen")
        }

        val activeColor = fields[1].lowercase()
        if (activeColor != "w" && activeColor != "b") {
            throw IllegalArgumentException("Invalid FEN position: $fen (invalid active color: ${fields[1]})")
        }

        val ranks = fields[0].split('/')
        if (ranks.size != 8) {
            throw IllegalArgumentException("Invalid FEN position: $fen (expected 8 ranks, got ${ranks.size})")
        }

        requireEngineSafePosition(board, fields[2], fen)
        return trimmed
    }

    /**
     * Stockfish assumes a legal standard position and can crash or loop on these shapes, so they are rejected
     * before reaching an engine (#862). Positions replayed from real standard games always satisfy them.
     */
    private fun requireEngineSafePosition(
        board: Board,
        castling: String,
        fen: String,
    ) {
        require(board.getPieceLocation(Piece.WHITE_KING).size == 1 && board.getPieceLocation(Piece.BLACK_KING).size == 1) {
            "Invalid FEN position: $fen (each side needs exactly one king)"
        }
        // No game can hold more, and a dynamic search stores the position and hands it to the background engine.
        Side.entries.forEach { side ->
            val pieces = Piece.entries.filter { it != Piece.NONE && it.pieceSide == side }
            val total = pieces.sumOf { board.getPieceLocation(it).size }
            val sidePawns = board.getPieceLocation(Piece.make(side, PieceType.PAWN)).size
            require(total <= MAX_PIECES && sidePawns <= MAX_PAWNS) { "Invalid FEN position: $fen (too many pieces)" }
        }
        val pawns = board.getPieceLocation(Piece.WHITE_PAWN) + board.getPieceLocation(Piece.BLACK_PAWN)
        require(pawns.none { it.rank == Rank.RANK_1 || it.rank == Rank.RANK_8 }) {
            "Invalid FEN position: $fen (pawn on the first or last rank)"
        }
        castling.filter { it != '-' }.forEach { right ->
            val homes = CASTLING_HOMES[right]
            require(homes != null && homes.all { (square, piece) -> board.getPiece(square) == piece }) {
                "Invalid FEN position: $fen (castling right '$right' without king and rook on their home squares)"
            }
        }
        val waitingSide = board.sideToMove.flip()
        require(board.squareAttackedBy(board.getKingSquare(waitingSide), board.sideToMove) == 0L) {
            "Invalid FEN position: $fen (the side not to move is in check)"
        }
    }

    private companion object {
        const val MAX_PIECES = 16
        const val MAX_PAWNS = 8
        val CASTLING_HOMES =
            mapOf(
                'K' to listOf(Square.E1 to Piece.WHITE_KING, Square.H1 to Piece.WHITE_ROOK),
                'Q' to listOf(Square.E1 to Piece.WHITE_KING, Square.A1 to Piece.WHITE_ROOK),
                'k' to listOf(Square.E8 to Piece.BLACK_KING, Square.H8 to Piece.BLACK_ROOK),
                'q' to listOf(Square.E8 to Piece.BLACK_KING, Square.A8 to Piece.BLACK_ROOK),
            )
    }
}
