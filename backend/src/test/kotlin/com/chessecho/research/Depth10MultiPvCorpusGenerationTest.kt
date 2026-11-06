package com.chessecho.research

import com.fasterxml.jackson.databind.DeserializationFeature
import com.fasterxml.jackson.databind.SerializationFeature
import com.fasterxml.jackson.module.kotlin.jacksonObjectMapper
import com.fasterxml.jackson.module.kotlin.readValue
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNotNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.io.File
import java.security.MessageDigest

class Depth10MultiPvCorpusGenerationTest {

    private val binaryPath = "/opt/homebrew/bin/stockfish"
    private val corpusFile = File("src/test/resources/research/corpus_a.json")
    private val cacheD16File = File("src/test/resources/research/engine_evaluation_cache_d16_mpv1.json")
    private val cacheD8File = File("src/test/resources/research/engine_evaluation_cache_d8_mpv3.json")
    private val cacheD10File = File("src/test/resources/research/engine_evaluation_cache_d10_mpv3.json")
    private val failureFile = File("src/test/resources/research/engine_evaluation_failures_d10_mpv3.json")
    private val receiptFile = File("src/test/resources/research/engine_evaluation_cache_d10_mpv3.json.complete")

    private val mapper = jacksonObjectMapper()
        .enable(SerializationFeature.INDENT_OUTPUT)
        .configure(DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES, false)

    private fun computeFileSha256(file: File): String {
        val digest = MessageDigest.getInstance("SHA-256")
        file.inputStream().use { fis ->
            val buffer = ByteArray(8192)
            var read: Int
            while (fis.read(buffer).also { read = it } != -1) {
                digest.update(buffer, 0, read)
            }
        }
        return digest.digest().joinToString("") { "%02x".format(it) }
    }

    @Test
    fun `test immutable reference data invariants`() {
        assertTrue(corpusFile.exists(), "corpus_a.json must exist")
        val corpusSha = computeFileSha256(corpusFile)
        assertEquals(
            "56e3fe2135ae4cd14c57b469499b67c3beb956044d9de341a9477b5aebc6ef60",
            corpusSha,
            "IMMUTABLE_REFERENCE_DATA invariant: corpus_a.json checksum mismatch"
        )

        assertTrue(cacheD16File.exists(), "engine_evaluation_cache_d16_mpv1.json must exist")
        val d16Sha = computeFileSha256(cacheD16File)
        assertEquals(
            "142aa3e56629843241484f4e8167c4f9f70af146d0630c07df9930e439c5ae36",
            d16Sha,
            "IMMUTABLE_REFERENCE_DATA invariant: D16 cache checksum mismatch"
        )

        assertTrue(cacheD8File.exists(), "engine_evaluation_cache_d8_mpv3.json must exist")
        val d8Sha = computeFileSha256(cacheD8File)
        assertEquals(
            "9dcc071468886b2fe8a45f3f737259094e24dc631285fd4058fff9721e6e03a9",
            d8Sha,
            "IMMUTABLE_D8_BASELINE invariant: D8 MPV3 cache checksum mismatch"
        )
    }

    @Test
    fun `test zero production changes invariant`() {
        val pb = ProcessBuilder("git", "status", "--porcelain", "src/main/")
        val proc = pb.start()
        val output = proc.inputStream.bufferedReader().readText().trim()
        proc.waitFor()
        assertEquals("", output, "ZERO_PRODUCTION_CHANGES invariant: backend/src/main/ must have zero modifications")
    }

    @Test
    fun `test generate or load Depth 10 MultiPV 3 batch and verify completion receipt`() {
        if (!File(binaryPath).exists()) {
            println("Skipping D10 batch test: $binaryPath not found")
            return
        }

        val generator = Depth10MultiPvCorpusGenerator(
            binaryPath = binaryPath,
            corpusFile = corpusFile,
            cacheFile = cacheD10File,
            failureFile = failureFile,
            receiptFile = receiptFile,
            workerCount = 6
        )

        val cache = generator.generateOrLoad()

        assertNotNull(cache)
        assertEquals(10000, cache.size, "D10 MPV3 cache must contain exactly 10,000 records")

        // Verify receipt existence and validity
        assertTrue(receiptFile.exists(), "Completion receipt file must exist")
        val receipt = generator.verifyCompletionReceipt()
        assertEquals("COMPLETE", receipt.status)
        assertEquals(10000, receipt.recordCount)
        assertEquals(cacheD10File.name, receipt.targetFile)
        val fileSha = computeFileSha256(cacheD10File)
        assertEquals(fileSha, receipt.sha256, "Receipt SHA-256 must match physical file digest")

        // Verify failure quarantine exists with 0 failures
        assertTrue(failureFile.exists(), "Failure quarantine file must exist")
        val failureArtifact: Depth8FailureQuarantineArtifact = mapper.readValue(failureFile)
        assertEquals(0, failureArtifact.metadata.failedCount, "Quarantined failures must be exactly 0")
        assertEquals(0, failureArtifact.failures.size)

        // Verify cache record invariants
        for (entry in cache.entries) {
            val key = entry.key
            val record = entry.value
            assertEquals(64, key.length)
            assertEquals(10, record.depth)
            assertEquals(3, record.multiPv)
            assertFalse(record.timedOut, "No record should be timed out in accepted cache")
            if (Depth8CacheKeyGenerator.isSupportedByEngine(record.canonicalFen)) {
                assertTrue(record.principalVariations.isNotEmpty())
            }
        }
    }
}
