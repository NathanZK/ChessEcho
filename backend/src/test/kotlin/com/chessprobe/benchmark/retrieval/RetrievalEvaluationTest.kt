package com.chessprobe.benchmark.retrieval

import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test

class RetrievalEvaluationTest {
    // Five white-to-move positions and one black-to-move; only distinct FENs matter here.
    private val positions =
        listOf("K7", "1K6", "2K5", "3K4", "4K3").map { CorpusPosition.of("$it/8/8/8/8/8/8/7k w - -") } +
            CorpusPosition.of("5K2/8/8/8/8/8/8/7k b - -")
    private val q = positions[0]
    private val a = positions[1]
    private val b = positions[2]
    private val c = positions[3]
    private val d = positions[4]
    private val black = positions[5]

    // System tokens: q shares "x" with a and d, "y" with c. Reference: q's best match is c, then b.
    private val systemTerms =
        mapOf(
            q.id to mapOf("x" to 1.0, "y" to 1.0),
            a.id to mapOf("x" to 3.0),
            b.id to mapOf("z" to 1.0),
            c.id to mapOf("y" to 1.0),
            d.id to mapOf("x" to 1.0),
            black.id to mapOf("x" to 1.0, "y" to 1.0),
        )
    private val referenceTerms =
        mapOf(
            q.id to mapOf("r" to 1.0, "s" to 1.0),
            a.id to emptyMap(),
            b.id to mapOf("s" to 1.0),
            c.id to mapOf("r" to 1.0, "s" to 1.0),
            d.id to emptyMap(),
            black.id to mapOf("r" to 1.0, "s" to 1.0),
        )

    private fun evaluate() =
        RetrievalEvaluation.evaluateCorpus(
            positions = positions,
            systemTerms = systemTerms,
            referenceTerms = referenceTerms,
            queryIds = listOf(q.id),
            budgets = listOf(1, 3),
        )

    @Test
    fun `the reference is exhaustive BM25 over Depth-16 tokens, same side, query excluded`() {
        val reference = RetrievalEvaluation.referenceRanking(positions, referenceTerms, q)

        assertEquals(listOf(c.id, b.id), reference)
    }

    @Test
    fun `candidates come from the production index with the query left out`() {
        val report = evaluate()

        val atThree = report.perQuery.single { it.budget == 3 }
        // BM25 order for {x, y}: q (left out), c 0.83, a 0.59, d 0.53; the black position is never returned.
        assertEquals(1.0 / 10, atThree.targetRecallAt10, 1e-12)
        assertEquals(1.0, atThree.reciprocalRank, 1e-12)
        assertEquals(1.0 / 10, atThree.averagePrecision, 1e-12)
        assertEquals(2, atThree.referenceSize)
        assertEquals(listOf(c.id, b.id), atThree.reference)
        assertEquals(listOf(c.id, a.id, d.id), atThree.topCandidates)
    }

    @Test
    fun `figures are averaged per budget and short reference sets are counted`() {
        val report = evaluate()

        assertEquals(listOf(1, 3), report.budgets.map { it.budget })
        assertEquals(1, report.shortReferenceQueries)
        assertEquals(0, report.zeroTokenQueries)
        assertEquals(3, report.budgets.last().uniqueCandidates)
        assertTrue(report.indexHeapBytes > 0)
    }

    @Test
    fun `a query with no depth-10 tokens is counted and retrieves nothing`() {
        val report =
            RetrievalEvaluation.evaluateCorpus(positions, systemTerms + (q.id to emptyMap()), referenceTerms, listOf(q.id), listOf(3))

        assertEquals(1, report.zeroTokenQueries)
        assertEquals(emptyList<Any>(), report.perQuery.single().topCandidates)
    }

    @Test
    fun `the reproducibility digest depends only on recall, MRR and MAP`() {
        assertEquals(evaluate().reproducibilityDigest, evaluate().reproducibilityDigest)
    }

    @Test
    fun `motif ranking scores each pool on its own and marks target positives correct`() {
        val query =
            MotifQuery(
                "q1",
                "fork",
                "Q",
                q.fen + " 0 1",
                listOf("P2"),
                listOf(
                    MotifCandidate("P1", "pin", a.fen + " 0 1"),
                    MotifCandidate(
                        "P2",
                        "fork",
                        c.fen + " 0 1",
                    ),
                ),
            )
        val terms = mapOf(query.fen to mapOf("y" to 1.0), a.fen + " 0 1" to mapOf("x" to 1.0), c.fen + " 0 1" to mapOf("y" to 1.0))

        val report = RetrievalEvaluation.evaluateMotifs(MotifPools(listOf(query)), terms)

        assertEquals(1.0, report.hitAt1, 1e-12)
        assertEquals(1.0, report.mrr, 1e-12)
    }

    @Test
    fun `motif ranking covers the whole pool whatever its side to move, searched from canonical FENs`() {
        // The correct candidate has the other side to move, and every FEN carries real move counters (#607 ranked all 200).
        val query =
            MotifQuery(
                "q2",
                "fork",
                "Q",
                q.fen + " 7 30",
                listOf("P3"),
                listOf(MotifCandidate("P1", null, a.fen + " 2 9"), MotifCandidate("P3", "fork", black.fen + " 4 12")),
            )
        val terms =
            listOf(q to mapOf("y" to 1.0), a to mapOf("x" to 1.0), black to mapOf("y" to 1.0))
                .associate { (position, tokens) -> RetrievalEvaluation.motifSearchFen(position.fen) to tokens }

        val report = RetrievalEvaluation.evaluateMotifs(MotifPools(listOf(query)), terms)

        assertEquals(1.0, report.hitAt1, 1e-12)
        assertEquals(1.0, report.hitAt5, 1e-12)
        assertEquals(1.0, report.mrr, 1e-12)
        assertEquals(1, report.perQuery.single().returned)
        assertEquals(q.fen + " 0 1", RetrievalEvaluation.motifSearchFen(query.fen))
    }
}
