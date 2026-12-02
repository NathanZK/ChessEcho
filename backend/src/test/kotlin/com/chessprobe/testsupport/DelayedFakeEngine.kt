package com.chessprobe.testsupport

import com.github.bhlangonijr.chesslib.Board
import java.io.BufferedReader
import java.io.ByteArrayInputStream
import java.io.InputStream
import java.io.InputStreamReader
import java.io.OutputStream
import java.io.PipedInputStream
import java.io.PipedOutputStream
import java.io.PrintWriter
import kotlin.concurrent.thread

/**
 * A UCI engine double that answers every `go` only after [goDelayMs], like a Stockfish on a slow host.
 *
 * Use [processStarter] as `StockfishService(processStarter = ...)`: each call starts an independent fake
 * process. The reported principal variation is the first legal move of the searched position, at the depth
 * the `go` command asked for, so every search that is allowed to finish completes normally.
 */
class DelayedFakeEngine(
    private val goDelayMs: Long,
) {
    /** Starts one fake engine process. */
    val processStarter: (List<String>) -> Process = { FakeEngineProcess(goDelayMs) }

    private class FakeEngineProcess(
        goDelayMs: Long,
    ) : Process() {
        private val toEngine = PipedOutputStream()
        private val engineInput = PipedInputStream(toEngine)
        private val engineOutput = PipedOutputStream()
        private val fromEngine = PipedInputStream(engineOutput)

        init {
            thread(isDaemon = true, name = "delayed-fake-engine") { respond(goDelayMs) }
        }

        private fun respond(goDelayMs: Long) {
            val out = PrintWriter(engineOutput, true)
            var fen = Board().fen
            try {
                BufferedReader(InputStreamReader(engineInput)).useLines { lines ->
                    for (line in lines) {
                        when {
                            line == "uci" -> out.println("uciok")
                            line == "isready" -> out.println("readyok")
                            line.startsWith("position fen ") -> fen = line.removePrefix("position fen ")
                            line.startsWith("go") -> {
                                Thread.sleep(goDelayMs)
                                val depth = Regex("depth (\\d+)").find(line)?.groupValues?.get(1) ?: "1"
                                val move =
                                    Board()
                                        .apply { loadFromFen(fen) }
                                        .legalMoves()
                                        .first()
                                        .toString()
                                out.println("info depth $depth score cp 20 nodes 100 pv $move")
                                out.println("bestmove $move")
                            }
                            line == "quit" -> return@useLines
                        }
                    }
                }
            } catch (_: java.io.IOException) {
                // The service closed the process (timeout or normal shutdown): nothing left to answer.
            } catch (_: InterruptedException) {
                Thread.currentThread().interrupt()
            } finally {
                runCatching { engineOutput.close() }
            }
        }

        override fun getOutputStream(): OutputStream = toEngine

        override fun getInputStream(): InputStream = fromEngine

        override fun getErrorStream(): InputStream = ByteArrayInputStream(ByteArray(0))

        override fun waitFor(): Int = 0

        override fun exitValue(): Int = 0

        override fun destroy() {
            runCatching { toEngine.close() }
            runCatching { engineOutput.close() }
        }

        override fun destroyForcibly(): Process {
            destroy()
            return this
        }
    }
}
