package com.chessprobe.service

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.assertThrows
import org.junit.jupiter.params.ParameterizedTest
import org.junit.jupiter.params.provider.ValueSource
import java.io.BufferedReader
import java.io.ByteArrayInputStream
import java.io.InputStream
import java.io.OutputStream
import java.io.StringReader

/** #862: every engine entry point validates and re-serializes its FEN before any engine I/O. */
class StockfishServiceFenBoundaryTest {
    private val startFen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"
    private var processStarts = 0
    private val service =
        StockfishService(processStarter = {
            processStarts++
            throw AssertionError("engine process must not start for an invalid FEN")
        })

    @ParameterizedTest
    @ValueSource(
        strings = [
            "$INJECTED_SUFFIX_FEN \nsetoption name Debug Log File value /tmp/stockfish.log",
            "$INJECTED_SUFFIX_FEN \rsetoption name Hash value 33554432",
            "not a fen at all",
        ],
    )
    fun `every process-starting entry point rejects the FEN before starting the engine`(fen: String) {
        val entryPoints: List<() -> Any?> =
            listOf(
                { service.analyzeMultiPv(fen, 16, 5) },
                { service.analyze(fen, 16, emptyList()) },
                { service.evaluateSingleMove(fen, "e4") },
                { service.analyzeFullPv(fen) },
                { service.resolveForcingPvContinuation(fen) },
                { service.batchResolveContinuations(fen, emptyList()) },
            )

        entryPoints.forEach { call -> assertThrows<IllegalArgumentException> { call() } }
        assertEquals(0, processStarts)
    }

    @Test
    fun `reader-driven entry points send no command for an injected FEN`() {
        val fen = "$INJECTED_SUFFIX_FEN \nsetoption name Threads value 1024"
        val sent = mutableListOf<String>()
        val reader = BufferedReader(StringReader(""))

        assertThrows<IllegalArgumentException> { service.analyzeFullPv(fen, reader = reader, sendCommand = { sent += it }) }
        assertThrows<IllegalArgumentException> {
            service.resolveForcingPvContinuation(fen, reader = reader, sendCommand = { sent += it })
        }
        assertEquals(emptyList<String>(), sent)
    }

    @Test
    fun `engine receives the re-serialized FEN rather than the caller's raw string`() {
        val written = StringBuilder()
        val engine =
            StockfishService(processStarter = {
                ScriptedProcess("uciok\nreadyok\ninfo depth 1 multipv 1 score cp 10 pv e2e4\nbestmove e2e4\n", written)
            })

        engine.analyzeMultiPv("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq -", 1, 1)

        // chesslib fills absent counters with "0 0"; Stockfish defaults them the same way, so the position is unchanged.
        val positionCommands = written.lines().filter { it.startsWith("position") }
        assertEquals(listOf("position fen rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 0"), positionCommands)
    }

    private class ScriptedProcess(
        output: String,
        private val written: StringBuilder,
    ) : Process() {
        private val input = ByteArrayInputStream(output.toByteArray())
        private val sink =
            object : OutputStream() {
                override fun write(b: Int) {
                    written.append(b.toChar())
                }
            }

        override fun getOutputStream(): OutputStream = sink

        override fun getInputStream(): InputStream = input

        override fun getErrorStream(): InputStream = ByteArrayInputStream(ByteArray(0))

        override fun waitFor(): Int = 0

        override fun exitValue(): Int = 0

        override fun destroy() {}
    }

    private companion object {
        const val INJECTED_SUFFIX_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"
    }
}
