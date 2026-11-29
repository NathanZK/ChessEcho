package com.chessprobe.service

import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.assertThrows
import org.junit.jupiter.api.assertTimeoutPreemptively
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.time.Duration
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference

/**
 * Lifecycle guarantees for Stockfish subprocesses (issue #803, spec section 4): every failure path
 * destroys the process, reads are bounded by a watchdog, EOF fails fast, and interrupts are preserved.
 */
class StockfishServiceLifecycleTest {
    private val startFen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"
    private val hangGuard: Duration = Duration.ofSeconds(5)

    @Test
    fun `evaluateSingleMove destroys process when engine stream throws`() {
        val process = LifecycleFakeProcess(ThrowingInputStream())
        val service = StockfishService(processStarter = { process })

        val result = service.evaluateSingleMove(startFen, "e4")

        assertNull(result)
        assertTrue(process.forciblyDestroyed.get(), "Expected destroyForcibly after stream failure")
    }

    @Test
    fun `evaluateSingleMove returns null within timeout and destroys process when engine stalls`() {
        val process = LifecycleFakeProcess.stalling()
        val service = StockfishService(processStarter = { process }, engineResponseTimeoutMs = SHORT_TIMEOUT_MS)

        val result = assertTimeoutPreemptively(hangGuard) { service.evaluateSingleMove(startFen, "e4") }

        assertNull(result)
        assertTrue(process.forciblyDestroyed.get(), "Expected destroyForcibly after watchdog timeout")
    }

    @Test
    fun `evaluateSingleMove returns null on EOF without hanging and destroys process`() {
        val process = LifecycleFakeProcess(ByteArrayInputStream(ByteArray(0)))
        val service = StockfishService(processStarter = { process })

        val result = assertTimeoutPreemptively(hangGuard) { service.evaluateSingleMove(startFen, "e4") }

        assertNull(result)
        assertTrue(process.forciblyDestroyed.get(), "Expected destroyForcibly after EOF")
    }

    @Test
    fun `evaluateSingleMove destroys process and preserves interrupt flag when interrupted`() {
        val process = LifecycleFakeProcess.stalling()
        val service = StockfishService(processStarter = { process }, engineResponseTimeoutMs = LONG_TIMEOUT_MS)
        val result = AtomicReference<PositionAnalysis?>()
        val interruptedAfter = AtomicBoolean(false)

        val worker =
            Thread {
                result.set(service.evaluateSingleMove(startFen, "e4"))
                interruptedAfter.set(Thread.currentThread().isInterrupted)
            }
        runAndInterrupt(worker, process)

        assertNull(result.get())
        assertTrue(interruptedAfter.get(), "Expected interrupt flag to be restored")
        assertTrue(process.forciblyDestroyed.get(), "Expected destroyForcibly after interrupt")
    }

    @Test
    fun `analyzeMultiPv throws within timeout and destroys process when handshake stalls`() {
        val process = LifecycleFakeProcess.stalling()
        val service = StockfishService(processStarter = { process }, engineResponseTimeoutMs = SHORT_TIMEOUT_MS)

        assertTimeoutPreemptively(hangGuard) {
            assertThrows<IOException> { service.analyzeMultiPv(startFen, 16, 3) }
        }
        assertTrue(process.forciblyDestroyed.get(), "Expected destroyForcibly after watchdog timeout")
    }

    @Test
    fun `analyzeMultiPv throws within timeout and destroys process when search stalls`() {
        val process = LifecycleFakeProcess.stalling(prefix = "uciok\nreadyok\ninfo depth 1 multipv 1 score cp 20 pv e2e4\n")
        val service = StockfishService(processStarter = { process }, engineResponseTimeoutMs = SHORT_TIMEOUT_MS)

        assertTimeoutPreemptively(hangGuard) {
            assertThrows<IOException> { service.analyzeMultiPv(startFen, 16, 3) }
        }
        assertTrue(process.forciblyDestroyed.get(), "Expected destroyForcibly after watchdog timeout")
    }

    @Test
    fun `analyzeMultiPv fails on EOF during handshake without hanging`() {
        val process = LifecycleFakeProcess(ByteArrayInputStream(ByteArray(0)))
        val service = StockfishService(processStarter = { process })

        assertTimeoutPreemptively(hangGuard) {
            assertThrows<IOException> { service.analyzeMultiPv(startFen, 16, 3) }
        }
        assertTrue(process.forciblyDestroyed.get(), "Expected destroyForcibly after EOF")
    }

    @Test
    fun `analyzeMultiPv fails on EOF before bestmove without hanging`() {
        val output = "uciok\nreadyok\ninfo depth 1 multipv 1 score cp 20 pv e2e4\n"
        val process = LifecycleFakeProcess(ByteArrayInputStream(output.toByteArray()))
        val service = StockfishService(processStarter = { process })

        assertTimeoutPreemptively(hangGuard) {
            assertThrows<IOException> { service.analyzeMultiPv(startFen, 16, 3) }
        }
        assertTrue(process.forciblyDestroyed.get(), "Expected destroyForcibly after EOF")
    }

    @Test
    fun `analyzeMultiPv destroys process and preserves interrupt flag when interrupted`() {
        val process = LifecycleFakeProcess.stalling()
        val service = StockfishService(processStarter = { process }, engineResponseTimeoutMs = LONG_TIMEOUT_MS)
        val thrown = AtomicReference<Throwable?>()
        val interruptedAfter = AtomicBoolean(false)

        val worker =
            Thread {
                try {
                    service.analyzeMultiPv(startFen, 16, 3)
                } catch (expected: Exception) {
                    thrown.set(expected)
                }
                interruptedAfter.set(Thread.currentThread().isInterrupted)
            }
        runAndInterrupt(worker, process)

        assertTrue(thrown.get() is InterruptedException, "Expected InterruptedException but got ${thrown.get()}")
        assertTrue(interruptedAfter.get(), "Expected interrupt flag to be restored")
        assertTrue(process.forciblyDestroyed.get(), "Expected destroyForcibly after interrupt")
    }

    @Test
    fun `analyzeMultiPv still returns candidates for a well-behaved engine`() {
        val output = "uciok\nreadyok\ninfo depth 1 multipv 1 score cp 20 pv e2e4\nbestmove e2e4\n"
        val process = LifecycleFakeProcess(ByteArrayInputStream(output.toByteArray()))
        val service = StockfishService(processStarter = { process })

        val candidates = service.analyzeMultiPv(startFen, 16, 1)

        assertNotNull(candidates.singleOrNull { it.move == "e4" })
        assertTrue(process.forciblyDestroyed.get(), "Expected process cleanup after successful analysis")
    }

    @Test
    fun `analyze throws within timeout and destroys process when handshake stalls`() {
        val process = LifecycleFakeProcess.stalling()
        val service = StockfishService(processStarter = { process }, engineResponseTimeoutMs = SHORT_TIMEOUT_MS)

        assertTimeoutPreemptively(hangGuard) {
            assertThrows<IOException> { service.analyze(startFen, 16, listOf("e4")) }
        }
        assertTrue(process.forciblyDestroyed.get(), "Expected destroyForcibly after watchdog timeout")
    }

    @Test
    fun `analyze throws within timeout and destroys process when engine never prints bestmove`() {
        val process = LifecycleFakeProcess.stalling(prefix = "uciok\ninfo depth 1 score cp 20 pv e2e4\n")
        val service = StockfishService(processStarter = { process }, engineResponseTimeoutMs = SHORT_TIMEOUT_MS)

        assertTimeoutPreemptively(hangGuard) {
            assertThrows<IOException> { service.analyze(startFen, 16, listOf("e4")) }
        }
        assertTrue(process.forciblyDestroyed.get(), "Expected destroyForcibly after watchdog timeout")
    }

    @Test
    fun `analyze fails on EOF before bestmove instead of returning an empty result`() {
        val process = LifecycleFakeProcess(ByteArrayInputStream("uciok\n".toByteArray()))
        val service = StockfishService(processStarter = { process })

        assertTimeoutPreemptively(hangGuard) {
            assertThrows<IOException> { service.analyze(startFen, 16, listOf("e4")) }
        }
        assertTrue(process.forciblyDestroyed.get(), "Expected destroyForcibly after EOF")
    }

    @Test
    fun `analyze still returns baseline and move results for a well-behaved engine`() {
        val output = "uciok\ninfo depth 1 score cp 20 pv e2e4\nbestmove e2e4\ninfo depth 1 score cp -15 pv e7e5\nbestmove e7e5\n"
        val process = LifecycleFakeProcess(ByteArrayInputStream(output.toByteArray()))
        val service = StockfishService(processStarter = { process })

        val results = service.analyze(startFen, 16, listOf("e4"))

        assertNotNull(results["baseline"])
        assertNotNull(results["e4"])
        assertTrue(process.forciblyDestroyed.get(), "Expected process cleanup after successful analysis")
    }

    private fun runAndInterrupt(
        worker: Thread,
        process: LifecycleFakeProcess,
    ) {
        worker.start()
        assertTrue(process.readStarted.await(hangGuard.toMillis(), TimeUnit.MILLISECONDS), "Engine read never started")
        worker.interrupt()
        worker.join(hangGuard.toMillis())
        assertTrue(!worker.isAlive, "Worker thread did not finish after interrupt")
    }

    /** Fake engine whose stdout is [stdout]; stdin is discarded. destroyForcibly releases any stalled read. */
    private class LifecycleFakeProcess(
        private val stdout: InputStream,
        val readStarted: CountDownLatch = CountDownLatch(0),
        private val released: CountDownLatch = CountDownLatch(0),
    ) : Process() {
        val forciblyDestroyed = AtomicBoolean(false)
        private val stdin = ByteArrayOutputStream()

        override fun getOutputStream(): OutputStream = stdin

        override fun getInputStream(): InputStream = stdout

        override fun getErrorStream(): InputStream = ByteArrayInputStream(ByteArray(0))

        override fun waitFor(): Int = 0

        /** Models an engine that exits promptly after `quit`, so cleanup never waits the full grace period. */
        override fun waitFor(
            timeout: Long,
            unit: TimeUnit,
        ): Boolean = true

        override fun exitValue(): Int = if (forciblyDestroyed.get()) 0 else throw IllegalThreadStateException("running")

        override fun isAlive(): Boolean = !forciblyDestroyed.get()

        override fun destroy() {
            destroyForcibly()
        }

        override fun destroyForcibly(): Process {
            forciblyDestroyed.set(true)
            released.countDown()
            return this
        }

        companion object {
            /** Emits [prefix], then blocks on read until the process is destroyed. */
            fun stalling(prefix: String = ""): LifecycleFakeProcess {
                val readStarted = CountDownLatch(1)
                val released = CountDownLatch(1)
                val stalled = StallingInputStream(readStarted, released)
                val stream = java.io.SequenceInputStream(ByteArrayInputStream(prefix.toByteArray()), stalled)
                return LifecycleFakeProcess(stream, readStarted, released)
            }
        }
    }

    private class StallingInputStream(
        private val readStarted: CountDownLatch,
        private val released: CountDownLatch,
    ) : InputStream() {
        override fun read(): Int {
            readStarted.countDown()
            released.await()
            throw IOException("Stream closed")
        }
    }

    private class ThrowingInputStream : InputStream() {
        override fun read(): Int = throw IOException("Broken engine pipe")
    }

    private companion object {
        const val SHORT_TIMEOUT_MS = 100L
        const val LONG_TIMEOUT_MS = 30_000L
    }
}
