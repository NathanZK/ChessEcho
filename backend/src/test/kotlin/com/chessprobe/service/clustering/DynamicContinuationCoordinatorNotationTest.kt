package com.chessprobe.service.clustering

import com.chessprobe.config.PositionClusteringProperties
import com.chessprobe.domain.clustering.TacticalResolutionStatus
import com.chessprobe.repository.PositionRepository
import com.chessprobe.repository.clustering.PositionContinuationArtifactRepository
import com.chessprobe.service.PvContinuationResult
import com.chessprobe.service.QuiescenceOptions
import com.chessprobe.service.StockfishService
import com.chessprobe.service.continuation.TerminationReason
import org.junit.jupiter.api.AfterEach
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Test
import org.mockito.kotlin.any
import org.mockito.kotlin.doReturn
import org.mockito.kotlin.mock
import org.springframework.transaction.support.TransactionTemplate

/** Issue #827: nominal PV moves may be stored in SAN (`Nf3`) or UCI (`g1f3`). */
class DynamicContinuationCoordinatorNotationTest {
    private val artifactRepository: PositionContinuationArtifactRepository = mock()
    private val positionRepository: PositionRepository =
        mock {
            on { findEligiblePositionsForContinuation(any(), any(), any(), any()) } doReturn emptyList()
        }
    private val stockfishService: StockfishService =
        mock {
            on { resolveForcingPvContinuation(any(), any<QuiescenceOptions>()) } doReturn
                PvContinuationResult(
                    originalFen = "fen",
                    terminalFen = "fen",
                    moves = emptyList(),
                    sanMoves = emptyList(),
                    score = null,
                    pliesResolved = 0,
                    isTerminal = false,
                    terminationReason = TerminationReason.QUIET_STOP,
                )
        }
    private val transactionManager = RecordingTransactionManager()

    private val coordinator =
        DynamicContinuationCoordinator(
            artifactRepository = artifactRepository,
            positionRepository = positionRepository,
            stockfishService = stockfishService,
            properties = PositionClusteringProperties(),
            transactionTemplate = TransactionTemplate(transactionManager),
            engineDigestProvider = { "test-engine-digest" },
        )

    @AfterEach
    fun tearDown() {
        coordinator.destroy()
    }

    @Test
    fun `resolveTacticalContinuation accepts SAN nominal moves and normalizes them to UCI`() {
        val rootFen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"

        val continuation =
            coordinator.resolveTacticalContinuation(
                rootFen = rootFen,
                nominalMoves = listOf("f3", "e5", "g4", "Qh4#"),
                achievedDepth = 10,
            )

        assertEquals(listOf("f2f3", "e7e5", "g2g4", "d8h4"), continuation.nominalMoves)
        assertEquals(listOf("f2f3", "e7e5", "g2g4", "d8h4"), continuation.resolvedMoves)
        assertEquals(TacticalResolutionStatus.RESOLVED_TERMINAL, continuation.resolutionStatus)
    }

    @Test
    fun `resolveTacticalContinuation accepts mixed SAN and UCI nominal moves`() {
        val rootFen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"

        val continuation =
            coordinator.resolveTacticalContinuation(
                rootFen = rootFen,
                nominalMoves = listOf("f2f3", "e5", "g2g4", "Qh4#"),
                achievedDepth = 10,
            )

        assertEquals(listOf("f2f3", "e7e5", "g2g4", "d8h4"), continuation.nominalMoves)
        assertEquals(TacticalResolutionStatus.RESOLVED_TERMINAL, continuation.resolutionStatus)
    }

    @Test
    fun `rejects SAN nominal move that is not legal in the position`() {
        val rootFen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"
        assertThrows(IllegalArgumentException::class.java) {
            coordinator.resolveTacticalContinuation(
                rootFen = rootFen,
                nominalMoves = listOf("Nf6"),
                achievedDepth = 10,
            )
        }
    }

    private fun nominalUci(
        fen: String,
        vararg moves: String,
    ): List<String> =
        coordinator
            .resolveTacticalContinuation(rootFen = fen, nominalMoves = moves.toList(), achievedDepth = 10)
            .nominalMoves

    @Test
    fun `accepts castling written with letters or zeros`() {
        val fen = "r3k2r/pppppppp/8/8/8/8/PPPPPPPP/R3K2R w KQkq - 0 1"
        assertEquals(listOf("e1g1"), nominalUci(fen, "O-O"))
        assertEquals(listOf("e1g1"), nominalUci(fen, "0-0+"))
        assertEquals(listOf("e1c1"), nominalUci(fen, "O-O-O"))
        assertEquals(listOf("e1c1"), nominalUci(fen, "0-0-0"))
    }

    @Test
    fun `accepts promotion in common SAN spellings`() {
        val fen = "8/4P3/8/8/8/8/k7/4K3 w - - 0 1"
        assertEquals(listOf("e7e8q"), nominalUci(fen, "e8=Q"))
        assertEquals(listOf("e7e8q"), nominalUci(fen, "e8Q+"))
        assertEquals(listOf("e7e8q"), nominalUci(fen, "e8=q"))
        assertEquals(listOf("e7e8n"), nominalUci(fen, "e8(N)"))
    }

    @Test
    fun `rejects pawn reaching the last rank without a promotion piece`() {
        val fen = "8/4P3/8/8/8/8/k7/4K3 w - - 0 1"
        assertThrows(IllegalArgumentException::class.java) { nominalUci(fen, "e8") }
    }

    @Test
    fun `accepts en passant captures with or without the e_p_ suffix`() {
        val fen = "4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 2"
        assertEquals(listOf("e5d6"), nominalUci(fen, "exd6"))
        assertEquals(listOf("e5d6"), nominalUci(fen, "exd6 e.p."))
    }

    @Test
    fun `uses disambiguation and tolerates over-disambiguated SAN`() {
        val fen = "4k3/8/8/8/8/5N2/8/1N2K3 w - - 0 1"
        assertEquals(listOf("b1d2"), nominalUci(fen, "Nbd2"))
        assertEquals(listOf("f3d2"), nominalUci(fen, "Nfd2"))
        assertEquals(listOf("b1d2"), nominalUci(fen, "Nb1d2"))
        val start = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"
        assertEquals(listOf("g1f3"), nominalUci(start, "Ngf3"))
    }

    @Test
    fun `rejects ambiguous SAN instead of guessing`() {
        val fen = "4k3/8/8/8/8/5N2/8/1N2K3 w - - 0 1"
        assertThrows(IllegalArgumentException::class.java) { nominalUci(fen, "Nd2") }
    }

    @Test
    fun `accepts captures annotated with check and evaluation symbols`() {
        val fen = "rnbqkbnr/ppp1pppp/8/3p4/4P3/8/PPPP1PPP/RNBQKBNR w KQkq d6 0 2"
        assertEquals(listOf("e4d5"), nominalUci(fen, "exd5!?"))
    }
}
