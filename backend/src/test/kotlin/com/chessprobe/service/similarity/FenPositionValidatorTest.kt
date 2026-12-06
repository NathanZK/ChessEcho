package com.chessprobe.service.similarity

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.params.ParameterizedTest
import org.junit.jupiter.params.provider.ValueSource

class FenPositionValidatorTest {
    private val validator = FenPositionValidator()

    @ParameterizedTest
    @ValueSource(
        strings = [
            "4k3/8/8/8/8/QQQQQQQQ/QQQQQQQQ/QQQ1K3 w - - 0 1",
            "4k3/8/8/8/8/P7/PPPPPPPP/4K3 w - - 0 1",
        ],
    )
    fun `validateOrthodoxFen refuses more pieces or pawns than a game can hold`(fen: String) {
        assertThrows(IllegalArgumentException::class.java) { validator.validateOrthodoxFen(fen) }
    }

    @Test
    fun `validateOrthodoxFen returns valid FEN unchanged`() {
        val startFen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"
        val result = validator.validateOrthodoxFen(startFen)

        assertEquals(startFen, result)
    }

    @Test
    fun `validateOrthodoxFen rejects embedded line breaks that would add UCI commands`() {
        listOf("\n", "\r").forEach { separator ->
            assertThrows(IllegalArgumentException::class.java) {
                validator.validateOrthodoxFen(
                    "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1 ${separator}setoption name Hash value 1",
                )
            }
        }
    }

    @Test
    fun `validateOrthodoxFen throws IllegalArgumentException on unparseable string`() {
        val ex =
            assertThrows(IllegalArgumentException::class.java) {
                validator.validateOrthodoxFen("this is not a fen")
            }

        assertTrue(ex.message?.contains("Invalid FEN position") == true)
    }

    @Test
    fun `validateOrthodoxFen throws IllegalArgumentException on malformed rank count`() {
        val ex =
            assertThrows(IllegalArgumentException::class.java) {
                validator.validateOrthodoxFen("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP w KQkq - 0 1") // only 7 ranks
            }

        assertTrue(ex.message?.contains("Invalid FEN position") == true)
    }

    @Test
    fun `validateOrthodoxFen throws IllegalArgumentException on invalid active side`() {
        val ex =
            assertThrows(IllegalArgumentException::class.java) {
                validator.validateOrthodoxFen("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR x KQkq - 0 1")
            }

        assertTrue(ex.message?.contains("Invalid FEN position") == true)
    }

    @Test
    fun `validateOrthodoxFen throws IllegalArgumentException on illegal piece characters`() {
        val ex =
            assertThrows(IllegalArgumentException::class.java) {
                validator.validateOrthodoxFen("zzzzzzzz/8/8/8/8/8/8/8 w - - 0 1")
            }
        assertTrue(ex.message?.contains("Invalid FEN position") == true)
    }

    @ParameterizedTest
    @ValueSource(
        strings = [
            "8/8/8/8/8/8/8/8 w - - 0 1", // no kings
            "8/8/8/8/8/8/8/4K3 w - - 0 1", // no black king
            "4k3/8/8/8/8/8/8/3KK3 w - - 0 1", // two white kings
            "3kk3/8/8/8/8/8/8/4K3 b - - 0 1", // two black kings
        ],
    )
    fun `validateOrthodoxFen rejects positions without exactly one king per side`(fen: String) {
        assertThrows(IllegalArgumentException::class.java) { validator.validateOrthodoxFen(fen) }
    }

    @ParameterizedTest
    @ValueSource(
        strings = [
            "4k3/8/8/8/8/8/8/4K3 w KQkq - 0 1", // rights but no rooks
            "r3k2r/8/8/8/8/8/8/R2K3R w K - 0 1", // white king off e1
            "r3k2r/8/8/8/8/8/8/R3K1R1 w K - 0 1", // h1 rook missing
            "r3k2r/8/8/8/8/8/8/1R2K2R w Q - 0 1", // a1 rook missing
            "1r2k2r/8/8/8/8/8/8/R3K2R w q - 0 1", // a8 rook missing
            "r3k1r1/8/8/8/8/8/8/R3K2R w k - 0 1", // h8 rook missing
            "r2k3r/8/8/8/8/8/8/R3K2R w kq - 0 1", // black king off e8
        ],
    )
    fun `validateOrthodoxFen rejects castling rights the placement cannot support`(fen: String) {
        assertThrows(IllegalArgumentException::class.java) { validator.validateOrthodoxFen(fen) }
    }

    // The frontend's parseFenInput refuses the same strings (positionImport.test.ts), so Practice is never opened on them.
    @ParameterizedTest
    @ValueSource(
        strings = [
            "r1bqk1nr/pppp1ppp/2n5/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4junk",
            "r1bqk1nr/pppp1ppp/2n5/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4junk 4",
            "r1bqk1nr/pppp1ppp/2n5/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4.5",
            "r1bqk1nr/pppp1ppp/2n5/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 2147483648", // beyond Int
            "r1bqk1nr/pppp1ppp/2n5/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 99999999999999999999 4",
        ],
    )
    fun `validateOrthodoxFen rejects text after a move counter`(fen: String) {
        assertThrows(IllegalArgumentException::class.java) { validator.validateOrthodoxFen(fen) }
    }

    @Test
    fun `validateOrthodoxFen rejects a position where the side not to move is in check`() {
        assertThrows(IllegalArgumentException::class.java) {
            validator.validateOrthodoxFen("4k3/8/8/8/8/8/8/4R1K1 w - - 0 1")
        }
    }

    @Test
    fun `validateOrthodoxFen rejects pawns on the first or last rank`() {
        listOf("P3k3/8/8/8/8/8/8/4K3 w - - 0 1", "4k3/8/8/8/8/8/8/p3K3 w - - 0 1").forEach { fen ->
            assertThrows(IllegalArgumentException::class.java) { validator.validateOrthodoxFen(fen) }
        }
    }

    @ParameterizedTest
    @ValueSource(
        strings = [
            "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1",
            "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq -",
            "Bnbqkbnr/p1pp1ppp/8/8/4p3/6P1/PPPPPP1P/RNBQK1NR b KQk - 0 4", // a8 rook captured at home
            "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPPKPPP/RNBQ1BNR b kq - 1 2", // white king moved
            "rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3", // side to move is checkmated
            "8/8/8/8/8/8/8/K6k w - - 0 1",
            "r1bqk1nr/pppp1ppp/2n5/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4",
        ],
    )
    fun `validateOrthodoxFen still accepts real-game positions`(fen: String) {
        assertEquals(fen, validator.validateOrthodoxFen(fen))
    }
}
