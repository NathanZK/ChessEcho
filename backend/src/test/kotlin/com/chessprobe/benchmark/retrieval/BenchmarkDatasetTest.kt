package com.chessprobe.benchmark.retrieval

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.assertThrows
import org.junit.jupiter.api.io.TempDir
import java.io.File

class BenchmarkDatasetTest {
    @TempDir
    lateinit var dir: File

    private val position = CorpusPosition.of("r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq -")
    private val line = ReferenceLine(position.id, 16, listOf("f1b5"), mapOf("B" to 1.0))

    private fun writeSample() =
        BenchmarkDataset.write(
            dir = dir,
            positions = listOf(position),
            depth16 = listOf(line),
            queries = QuerySet(seed = 1, ids = listOf(position.id), fens = listOf(position.fen)),
            engineSha256 = "abc",
            info = mapOf("month" to "2025-06"),
        )

    @Test
    fun `a written dataset reads back after its manifest checks out`() {
        writeSample()

        val dataset = BenchmarkDataset.load(dir, engineSha256 = "abc")

        assertEquals(listOf(position), dataset.positions)
        assertEquals(listOf(line), dataset.depth16)
        assertEquals(listOf(position.id), dataset.queries.ids)
        assertEquals("2025-06", dataset.manifest.info["month"])
    }

    @Test
    fun `a changed file fails the manifest check and names the file`() {
        writeSample()
        File(dir, "queries.json").appendText(" ")

        val error = assertThrows<IllegalStateException> { BenchmarkDataset.load(dir, engineSha256 = "abc") }

        assertTrue(error.message!!.contains("queries.json"), error.message)
    }

    @Test
    fun `an engine binary other than the recorded one fails the run`() {
        writeSample()

        val error = assertThrows<IllegalStateException> { BenchmarkDataset.load(dir, engineSha256 = "other") }

        assertTrue(error.message!!.contains("SHA-256"), error.message)
    }

    @Test
    fun `writing the same content twice gives byte-identical files`() {
        writeSample()
        val first = BenchmarkDataset.sha256(File(dir, BenchmarkDataset.POSITIONS))
        writeSample()

        assertEquals(first, BenchmarkDataset.sha256(File(dir, BenchmarkDataset.POSITIONS)))
    }

    @Test
    fun `the committed corpora match their manifests`() {
        val committed = listOf("main", "second").map { File("src/test/resources/retrieval-benchmark/$it") }.filter { it.isDirectory }

        assertTrue(committed.isNotEmpty())
        committed.forEach { BenchmarkDataset.verify(it) }
    }

    @Test
    fun `position ids are derived from the canonical FEN`() {
        assertEquals(position.id, CorpusPosition.of(position.fen).id)
        assertEquals("w", position.side)
    }
}
