package com.chessecho.research

import com.fasterxml.jackson.module.kotlin.jacksonObjectMapper
import com.fasterxml.jackson.module.kotlin.readValue
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.io.File

class Depth10GraphValidationExperimentTest {

    private val experiment = Depth10GraphValidationExperiment()
    private val mapper = jacksonObjectMapper()

    @Test
    fun `verifies input cache integrity and sha256 checksums`() {
        // Assert input caches exist and have correct SHA-256
        experiment.verifyInputIntegrity()
    }

    @Test
    fun `executes full-corpus 3x3 factorial graph validation experiment and verifies output integrity`() {
        val results = experiment.runExperiment()

        // 1. Metadata verification
        assertEquals("SPEC-RESEARCH-DYNAMIC-SIMILARITY-DEPTH10-GRAPH-VALIDATION", results.metadata.specId)
        assertEquals(10000, results.metadata.corpusSize)
        assertEquals(5025, results.metadata.whiteCount)
        assertEquals(4975, results.metadata.blackCount)
        assertEquals(200, results.metadata.candidateBudgetN)
        assertNotNull(results.metadata.executionTimestamp)

        // 2. Random baselines verification
        assertTrue(results.randomBaselines.unfiltered in 0.0..1.0)
        assertTrue(results.randomBaselines.th07 in 0.0..1.0)
        assertTrue(results.randomBaselines.th05 in 0.0..1.0)
        assertEquals(10000, results.randomBaselines.sampleSize)
        assertEquals(42L, results.randomBaselines.seed)

        // 3. Exactly 9 primary configurations
        assertEquals(9, results.configurations.size)
        val expectedConfigIds = setOf(
            "G_D10_UNF_K10", "G_D10_UNF_K25", "G_D10_UNF_K40",
            "G_D10_TH07_K10", "G_D10_TH07_K25", "G_D10_TH07_K40",
            "G_D10_TH05_K10", "G_D10_TH05_K25", "G_D10_TH05_K40",
        )
        assertEquals(expectedConfigIds, results.configurations.map { it.configurationId }.toSet())

        // 4. Verify each configuration's metrics conform to bounds
        for (cfg in results.configurations) {
            val dimA = cfg.dimensionA_topology
            val dimB = cfg.dimensionB_neighbourhood
            val dimC = cfg.dimensionC_clustering
            val dimD = cfg.dimensionD_semantics

            // Dimension A: Topology
            assertEquals(10000, dimA.nodeCount)
            assertEquals(dimA.edgeCount, dimA.edgeCountWhite + dimA.edgeCountBlack)
            assertTrue(dimA.edgeCount >= 0)
            assertTrue(dimA.isolateRate in 0.0..1.0)
            assertEquals(dimA.isolateCount, kotlin.math.round(dimA.isolateRate * 10000.0).toInt())
            assertTrue(dimA.degreeMax >= dimA.degreeMedian)
            assertTrue(dimA.gccMax in 0.0..1.0)
            assertTrue(dimA.gccWhite in 0.0..1.0)
            assertTrue(dimA.gccBlack in 0.0..1.0)

            // Defensible theoretical edge bound: |E| <= |V| * (K/2 + 1)
            val maxTheoreticalEdges = 10000 * (cfg.k / 2 + 1)
            assertTrue(dimA.edgeCount <= maxTheoreticalEdges, "Edge count ${dimA.edgeCount} exceeds theoretical bound $maxTheoreticalEdges")

            // Unthresholded degree diagnostics purity
            assertTrue(dimA.unthresholdedDegreeMax >= dimA.unthresholdedDegreeMedian)
            assertTrue(dimA.unthresholdedIsolateRate in 0.0..1.0)

            // Dimension B: Neighbourhood
            assertTrue(dimB.reciprocalMnnRateGlobal in 0.0..1.0)
            assertEquals(dimA.edgeCount, dimB.strictEdgesCount + dimB.rescueEdgesCount)
            assertEquals(1.0, dimB.strictRatio + dimB.rescueRatio, 1e-6)
            assertTrue(dimB.refNeighbourAgreementQ250 in 0.0..1.0)
            assertTrue(dimB.jaccardOverlapVsUnfiltered in 0.0..1.0)

            // Dimension C: Clustering
            assertEquals(dimC.communityCount, dimC.communityCountWhite + dimC.communityCountBlack)
            assertTrue(dimC.singletonRate in 0.0..1.0)
            assertTrue(dimC.smallCommunityRate in 0.0..1.0)
            assertTrue(dimC.nmiMinCommon in 0.0..1.0)
            assertTrue(dimC.nmiMinFull in 0.0..1.0)
            assertTrue(dimC.viSeed42Vs43Common >= 0.0)
            assertTrue(dimC.viSeed42Vs43Full >= 0.0)
            assertTrue(dimC.isolateOverlapJaccardMin in 0.0..1.0)
            assertTrue(dimC.crossConfigNmiCommonVsUnfiltered in 0.0..1.0)

            // Dimension D: Semantics
            assertTrue(dimD.intraClusterDynamicSimMean in 0.0..1.0)
            assertTrue(dimD.interClusterCentroidSimilarityMean in 0.0..1.0)
            assertEquals(1.0 - dimD.interClusterCentroidSimilarityMean, dimD.interClusterCentroidDistanceMean, 1e-6)
            assertTrue(dimD.intraOverRandomRatio >= 0.0)
        }

        // 5. Resolution sweep verification (3 configs x 3 gammas = 9 entries)
        assertEquals(9, results.resolutionSweep.size)
        for (entry in results.resolutionSweep) {
            assertTrue(entry.configurationId in setOf("G_D10_UNF_K25", "G_D10_TH07_K25", "G_D10_TH05_K25"))
            assertTrue(entry.rbResolution in setOf(1.00, 1.25, 1.50))
            assertEquals(42L, entry.seed)
            assertTrue(entry.communityCount > 0)
            assertTrue(entry.singletonRate in 0.0..1.0)
        }

        // 6. Artifact and receipt file verification
        val resultsFile = File("src/test/resources/research/depth10_graph_validation_results.json")
        val receiptFile = File("src/test/resources/research/depth10_graph_validation_results.json.complete")

        assertTrue(resultsFile.exists() && resultsFile.length() > 0)
        assertTrue(receiptFile.exists() && receiptFile.length() > 0)

        val receipt: CompletionReceipt = mapper.readValue(receiptFile)
        assertEquals("depth10_graph_validation_results.json", receipt.targetFile)
        assertEquals(9, receipt.recordCount)
        assertEquals("3x3", receipt.matrix)
        assertTrue(receipt.status in setOf("COMPLETE", "COMPLETE_GATE_FAILURE"))

        val fileSha = Depth10GraphValidationExperiment.computeSha256(resultsFile)
        assertEquals(fileSha, receipt.sha256)

        // 7. Qualitative motif sampling protocol verification
        val motifs = experiment.sampleCommunityMotifs("G_D10_UNF_K25", results)
        assertTrue(motifs.isNotEmpty())
        for (m in motifs) {
            assertTrue(m.size > 0)
            assertTrue(m.coreFens.isNotEmpty())
            assertTrue(m.boundaryFens.isNotEmpty())
        }
    }
}
