package com.chessecho.research

import com.fasterxml.jackson.databind.DeserializationFeature
import com.fasterxml.jackson.databind.SerializationFeature
import com.fasterxml.jackson.module.kotlin.jacksonObjectMapper
import com.fasterxml.jackson.module.kotlin.readValue
import java.io.File
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.security.MessageDigest
import java.time.Instant
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

/**
 * Parallel batch generator for Corpus A at Depth 10 MultiPV 3 according to
 * SPEC-RESEARCH-DYNAMIC-SIMILARITY-DEPTH10-MULTIPV3 (§6, §7, §9).
 */
class Depth10MultiPvCorpusGenerator(
    val binaryPath: String = "/opt/homebrew/bin/stockfish",
    val binarySha256: String = Depth8CacheKeyGenerator.DEFAULT_STOCKFISH_SHA256,
    val corpusFile: File = File("src/test/resources/research/corpus_a.json"),
    val cacheFile: File = File("src/test/resources/research/engine_evaluation_cache_d10_mpv3.json"),
    val failureFile: File = File("src/test/resources/research/engine_evaluation_failures_d10_mpv3.json"),
    val receiptFile: File = File("src/test/resources/research/engine_evaluation_cache_d10_mpv3.json.complete"),
    val workerCount: Int = 6,
    val nominalDepth: Int = 10,
    val configuredMultiPv: Int = 3,
) {
    private val mapper = jacksonObjectMapper()
        .enable(SerializationFeature.INDENT_OUTPUT)
        .configure(DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES, false)

    fun computeFileSha256(file: File): String {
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

    fun verifyCompletionReceipt(): Depth8CacheCompletionReceipt {
        require(receiptFile.exists()) { "Completion receipt file ${receiptFile.name} does not exist" }
        require(cacheFile.exists()) { "Target cache file ${cacheFile.name} does not exist" }

        val receipt: Depth8CacheCompletionReceipt = mapper.readValue(receiptFile)
        require(receipt.status == "COMPLETE") { "Receipt status must be COMPLETE, got ${receipt.status}" }
        require(receipt.recordCount == 10000) { "Receipt recordCount must be 10000, got ${receipt.recordCount}" }
        require(receipt.targetFile == cacheFile.name) {
            "Receipt targetFile (${receipt.targetFile}) does not match cache file (${cacheFile.name})"
        }

        val actualSha = computeFileSha256(cacheFile)
        require(receipt.sha256.equals(actualSha, ignoreCase = true)) {
            "Receipt SHA-256 (${receipt.sha256}) does not match actual file SHA-256 ($actualSha)"
        }

        return receipt
    }

    private fun cleanupTempFiles() {
        val parent = cacheFile.parentFile ?: return
        if (!parent.exists()) return
        val tmpFiles = parent.listFiles { f ->
            f.name.startsWith(cacheFile.name) && f.name.endsWith(".tmp")
        } ?: emptyArray()
        for (f in tmpFiles) {
            try {
                f.delete()
            } catch (_: Exception) {
            }
        }
    }

    private fun saveCacheAtomically(cache: Map<String, Depth8CachedEngineRecord>) {
        val snapshot = HashMap(cache)
        val parent = cacheFile.parentFile ?: File(".")
        parent.mkdirs()
        val tmpFile = File(parent, "${cacheFile.name}.${UUID.randomUUID()}.tmp")
        tmpFile.deleteOnExit()
        mapper.writeValue(tmpFile, snapshot)
        Files.move(
            tmpFile.toPath(),
            cacheFile.toPath(),
            StandardCopyOption.ATOMIC_MOVE,
            StandardCopyOption.REPLACE_EXISTING,
        )
    }

    private fun saveReceiptAtomically(sha256: String, recordCount: Int) {
        val receipt = Depth8CacheCompletionReceipt(
            targetFile = cacheFile.name,
            sha256 = sha256,
            recordCount = recordCount,
            generatedAt = Instant.now().toString(),
            status = "COMPLETE",
        )
        val parent = receiptFile.parentFile ?: File(".")
        parent.mkdirs()
        val tmpFile = File(parent, "${receiptFile.name}.${UUID.randomUUID()}.tmp")
        tmpFile.deleteOnExit()
        mapper.writeValue(tmpFile, receipt)
        Files.move(
            tmpFile.toPath(),
            receiptFile.toPath(),
            StandardCopyOption.ATOMIC_MOVE,
            StandardCopyOption.REPLACE_EXISTING,
        )
    }

    private fun saveFailureQuarantine(failures: List<Depth8EngineFailureRecord>) {
        val artifact = Depth8FailureQuarantineArtifact(
            metadata = FailureQuarantineMetadata(
                experimentId = "EXP-ISSUE-723-DEPTH10-FAILURES",
                generatedAt = Instant.now().toString(),
                failedCount = failures.size,
            ),
            failures = failures,
        )
        val parent = failureFile.parentFile ?: File(".")
        parent.mkdirs()
        val tmpFile = File(parent, "${failureFile.name}.${UUID.randomUUID()}.tmp")
        tmpFile.deleteOnExit()
        mapper.writeValue(tmpFile, artifact)
        Files.move(
            tmpFile.toPath(),
            failureFile.toPath(),
            StandardCopyOption.ATOMIC_MOVE,
            StandardCopyOption.REPLACE_EXISTING,
        )
    }

    fun generateOrLoad(): Map<String, Depth8CachedEngineRecord> {
        // 1. Check if valid completed cache and receipt exist
        if (receiptFile.exists() && cacheFile.exists()) {
            try {
                verifyCompletionReceipt()
                val existing: Map<String, Depth8CachedEngineRecord> = mapper.readValue(cacheFile)
                if (existing.size == 10000) {
                    println("Verified existing completed D10 MPV3 cache with 10,000 records.")
                    return existing
                }
            } catch (e: Exception) {
                System.err.println("Existing receipt verification failed: ${e.message}. Resuming batch generation...")
            }
        }

        cleanupTempFiles()

        val corpus: List<CorpusEntry> = mapper.readValue(corpusFile)
        val cache = ConcurrentHashMap<String, Depth8CachedEngineRecord>()

        if (cacheFile.exists()) {
            try {
                val existing: Map<String, Depth8CachedEngineRecord> = mapper.readValue(cacheFile)
                cache.putAll(existing)
                println("Loaded ${cache.size} existing records from ${cacheFile.name}")
            } catch (e: Exception) {
                System.err.println("Warning: failed to read existing cache from ${cacheFile.name}: ${e.message}")
            }
        }

        val pendingEntries = corpus.filter { entry ->
            val normFen = Depth8CacheKeyGenerator.normalizeFen(entry.canonicalFen)
            val key = Depth8CacheKeyGenerator.computeCacheKey(
                multiPv = configuredMultiPv,
                normalizedFen = normFen,
                binarySha256 = binarySha256,
                depth = nominalDepth,
            )
            !cache.containsKey(key)
        }

        println("D10 MPV3 Batch Generation: Total ${corpus.size}, Cached ${cache.size}, Pending ${pendingEntries.size}")

        if (pendingEntries.isEmpty() && cache.size == 10000) {
            saveCacheAtomically(cache)
            saveFailureQuarantine(emptyList())
            val fileSha = computeFileSha256(cacheFile)
            saveReceiptAtomically(fileSha, cache.size)
            return cache
        }

        val pool = Executors.newFixedThreadPool(workerCount)
        val workers = (1..workerCount).map {
            Depth8EngineWorker(
                binaryPath = binaryPath,
                binarySha256 = binarySha256,
                configuredMultiPv = configuredMultiPv,
                nominalDepth = nominalDepth,
            )
        }

        val failedInPass1 = ConcurrentHashMap<CorpusEntry, String>()
        val completedCount = AtomicInteger(cache.size)
        val totalExpected = corpus.size
        val startTime = System.currentTimeMillis()

        try {
            // Pass 1: Batch execution across 6 persistent workers
            val chunked = pendingEntries.chunked(workerCount)
            for (chunk in chunked) {
                val futures = chunk.mapIndexed { idx, entry ->
                    val workerIndex = idx % workerCount
                    val worker = workers[workerIndex]
                    pool.submit {
                        val normFen = Depth8CacheKeyGenerator.normalizeFen(entry.canonicalFen)
                        val key = Depth8CacheKeyGenerator.computeCacheKey(
                            multiPv = configuredMultiPv,
                            normalizedFen = normFen,
                            binarySha256 = binarySha256,
                            depth = nominalDepth,
                        )
                        try {
                            val record = worker.evaluate(entry.canonicalFen)
                            cache[key] = record
                            val done = completedCount.incrementAndGet()
                            if (done % 1000 == 0 || done == totalExpected) {
                                val elapsedSec = (System.currentTimeMillis() - startTime) / 1000.0
                                val rate = if (elapsedSec > 0) (done - (totalExpected - pendingEntries.size)) / elapsedSec else 0.0
                                println("D10 MPV3 Progress: $done / $totalExpected (${String.format("%.1f", rate)} pos/s, elapsed: ${String.format("%.1f", elapsedSec)}s)")
                                saveCacheAtomically(cache)
                            }
                        } catch (e: Exception) {
                            System.err.println("Pass 1 error evaluating ${entry.canonicalFen}: ${e.message}")
                            failedInPass1[entry] = e.message ?: "Unknown worker evaluation failure"
                        }
                    }
                }
                for (f in futures) {
                    f.get()
                }
            }

            // Pass 2: Targeted retry pass for any failed positions
            val finalFailures = mutableListOf<Depth8EngineFailureRecord>()
            if (failedInPass1.isNotEmpty()) {
                println("Initiating Pass 2 targeted recovery for ${failedInPass1.size} positions...")
                for ((entry, reason) in failedInPass1) {
                    val normFen = Depth8CacheKeyGenerator.normalizeFen(entry.canonicalFen)
                    val key = Depth8CacheKeyGenerator.computeCacheKey(
                        multiPv = configuredMultiPv,
                        normalizedFen = normFen,
                        binarySha256 = binarySha256,
                        depth = nominalDepth,
                    )
                    try {
                        val record = workers[0].evaluate(entry.canonicalFen)
                        cache[key] = record
                        completedCount.incrementAndGet()
                        println("Pass 2 recovered: ${entry.canonicalFen}")
                    } catch (e2: Exception) {
                        System.err.println("Pass 2 permanent failure for ${entry.canonicalFen}: ${e2.message}")
                        finalFailures.add(
                            Depth8EngineFailureRecord(
                                canonicalFen = entry.canonicalFen,
                                failed = true,
                                timedOut = e2.message?.contains("timeout", ignoreCase = true) ?: false,
                                scoreCp = null,
                                retryCount = 6,
                                errorReason = e2.message ?: reason,
                                elapsedMs = 0L,
                            ),
                        )
                    }
                }
            }

            saveCacheAtomically(cache)
            saveFailureQuarantine(finalFailures)

            if (finalFailures.isNotEmpty()) {
                throw IllegalStateException(
                    "D10 MPV3 batch generation failed for ${finalFailures.size} positions. Batch aborted without completion receipt.",
                )
            }

            require(cache.size == 10000) { "Cache size must be exactly 10,000, got ${cache.size}" }
            val fileSha = computeFileSha256(cacheFile)
            saveReceiptAtomically(fileSha, cache.size)
            println("D10 MPV3 Batch Generation completed successfully. Receipt issued: $fileSha")

            return cache
        } finally {
            pool.shutdown()
            pool.awaitTermination(60, TimeUnit.SECONDS)
            workers.forEach { it.close() }
        }
    }
}
