package com.chessprobe.benchmark.retrieval

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class LichessCorpusSamplerTest {
    private fun fixture() = javaClass.getResourceAsStream("/retrieval-benchmark/fixtures/tiny.pgn")!!

    private fun sample(
        takeEvery: Int = 1,
        poolTarget: Int = 1_000,
        exclude: Set<String> = emptySet(),
    ) = fixture().use { LichessCorpusSampler.collectPool(it, takeEvery, poolTarget, exclude) }

    @Test
    fun `only rated blitz and rapid standard games with both players 1200 to 2000 qualify`() {
        val pool = sample()

        assertEquals(6, pool.gamesRead)
        assertEquals(3, pool.qualifyingGames)
        assertEquals(3, pool.gamesTaken)
    }

    @Test
    fun `positions are at least nine plies apart and the start offset alternates by game`() {
        assertEquals(listOf(1, 10, 19, 28), LichessCorpusSampler.samplePlies(plyCount = 32, gameIndex = 0))
        assertEquals(listOf(2, 11, 20), LichessCorpusSampler.samplePlies(plyCount = 24, gameIndex = 1))
    }

    @Test
    fun `the pool holds every sampled position of the taken games once`() {
        val pool = sample()

        assertEquals(7, pool.positions.size)
        assertEquals(
            pool.positions.size,
            pool.positions
                .map { it.fen }
                .distinct()
                .size,
        )
        assertTrue(pool.positions.all { it.fen.split(" ").size == 4 })
    }

    @Test
    fun `take every k-th qualifying game`() {
        val pool = sample(takeEvery = 2)

        assertEquals(2, pool.gamesTaken)
        assertEquals(4, pool.positions.size)
    }

    @Test
    fun `a qualifying game whose moves do not parse is counted, not sampled`() {
        val pool = sample()

        assertEquals(1, pool.parseFailures)
        assertEquals(7, pool.positions.size)
    }

    @Test
    fun `reading stops once the pool is full`() {
        val pool = sample(poolTarget = 3)

        assertEquals(1, pool.gamesTaken)
        assertEquals(1, pool.gamesRead)
    }

    @Test
    fun `excluded FENs are dropped and counted`() {
        val first = sample().positions.first().fen

        val pool = sample(exclude = setOf(first))

        assertEquals(6, pool.positions.size)
        assertEquals(1, pool.excludedCount)
    }

    @Test
    fun `nothing from the PGN headers but ECO reaches the pool`() {
        val text = BenchmarkDataset.mapper.writeValueAsString(sample())

        assertFalse(text.contains("Fixture"), text)
        assertFalse(text.contains("lichess.org"), text)
    }

    @Test
    fun `balanced selection is deterministic for a seed`() {
        val pool = sample().positions

        val first = LichessCorpusSampler.balance(pool, targetSize = 20, seed = 823)

        assertEquals(first, LichessCorpusSampler.balance(pool, targetSize = 20, seed = 823))
        assertTrue(first.isNotEmpty())
        assertTrue(first != LichessCorpusSampler.balance(pool, targetSize = 20, seed = 1), "a seed changes the order")
    }

    @Test
    fun `balanced selection caps each opening family`() {
        val family = (1..30).map { SampledPosition("w$it w - -", "w", GamePhase.MIDDLEGAME, "C6") }
        val others = (1..10).map { SampledPosition("b$it b - -", "b", GamePhase.MIDDLEGAME, "B$it") }

        // Target 20: family C6 gets 14% (2) in the first pass and 15% (3) in the top-up pass.
        val selected = LichessCorpusSampler.balance(family + others, targetSize = 20, seed = 1)

        assertEquals(3 + 10, selected.size)
        assertEquals(3, selected.count { it.ecoFamily == "C6" })
    }
}
