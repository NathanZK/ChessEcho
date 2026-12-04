package com.chessprobe.benchmark.retrieval

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.io.File

class MotifPoolsTest {
    private val dir = File("src/test/resources/retrieval-benchmark/motif")

    @Test
    fun `the committed pools match their manifest and keep the #607 shape`() {
        val pools = MotifPools.load(dir)

        assertEquals(32, pools.queries.size)
        pools.queries.forEach { query ->
            assertEquals(200, query.candidates.size, query.queryId)
            val ids = query.candidates.map { it.puzzleId }.toSet()
            assertTrue(ids.containsAll(query.targetPositives), query.queryId)
        }
    }

    @Test
    fun `the committed pools carry no game links`() {
        val bytes =
            java.util.zip
                .GZIPInputStream(File(dir, MotifPools.FILE).inputStream())
                .readBytes()

        assertTrue(!String(bytes).contains("lichess.org"))
    }
}
