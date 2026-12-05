package com.chessprobe.benchmark.retrieval

import com.chessprobe.similarity.PositionDocument
import com.fasterxml.jackson.databind.SerializationFeature
import com.fasterxml.jackson.module.kotlin.jacksonObjectMapper
import com.fasterxml.jackson.module.kotlin.readValue
import java.io.File
import java.security.MessageDigest
import java.util.UUID
import java.util.zip.GZIPInputStream
import java.util.zip.GZIPOutputStream

/** One corpus position: canonical 4-field FEN, side to move and an id derived from the FEN. */
data class CorpusPosition(
    val id: UUID,
    val fen: String,
    val side: String,
) {
    companion object {
        fun of(canonicalFen: String) =
            CorpusPosition(
                id = UUID.nameUUIDFromBytes(canonicalFen.toByteArray()),
                fen = canonicalFen,
                side = PositionDocument.parseSideToMove(canonicalFen),
            )
    }
}

/** A position's Depth-16 MultiPV 1 line (UCI) and its dynamic tokens: the source of truth. */
data class ReferenceLine(
    val id: UUID,
    val depth: Int,
    val pv: List<String>,
    val tokens: Map<String, Double>,
)

/** The query positions, drawn with [seed]: their ids and, listed explicitly, their canonical FENs. */
data class QuerySet(
    val seed: Long,
    val ids: List<UUID>,
    val fens: List<String>,
)

/** SHA-256 of every dataset file, the engine binary the Depth-16 cache was built with, and how the set was built. */
data class DatasetManifest(
    val files: Map<String, String>,
    val engineSha256: String,
    val info: Map<String, Any?>,
)

/** A committed corpus, loaded only after every file matched its manifest. */
data class LoadedDataset(
    val positions: List<CorpusPosition>,
    val depth16: List<ReferenceLine>,
    val queries: QuerySet,
    val manifest: DatasetManifest,
)

/** Reads and writes a corpus directory: gzipped JSON lines plus `manifest.json`. Output is byte-stable. */
object BenchmarkDataset {
    const val POSITIONS = "positions.jsonl.gz"
    const val DEPTH16 = "depth16.jsonl.gz"
    const val QUERIES = "queries.json"
    const val MANIFEST = "manifest.json"

    val mapper =
        jacksonObjectMapper()
            .enable(SerializationFeature.ORDER_MAP_ENTRIES_BY_KEYS)
            .enable(SerializationFeature.INDENT_OUTPUT)
    val lineMapper = jacksonObjectMapper().enable(SerializationFeature.ORDER_MAP_ENTRIES_BY_KEYS)

    fun write(
        dir: File,
        positions: List<CorpusPosition>,
        depth16: List<ReferenceLine>,
        queries: QuerySet,
        engineSha256: String,
        info: Map<String, Any?>,
    ): DatasetManifest {
        dir.mkdirs()
        writeJsonlGz(File(dir, POSITIONS), positions)
        writeJsonlGz(File(dir, DEPTH16), depth16)
        mapper.writeValue(File(dir, QUERIES), queries)
        val files = listOf(POSITIONS, DEPTH16, QUERIES).associateWith { sha256(File(dir, it)) }
        return DatasetManifest(files, engineSha256, info).also { mapper.writeValue(File(dir, MANIFEST), it) }
    }

    /** Fails when a file is missing or changed, or when [engineSha256] is not the binary the set was built with. */
    fun load(
        dir: File,
        engineSha256: String,
    ): LoadedDataset {
        val manifest = verify(dir)
        check(manifest.engineSha256 == engineSha256) {
            "Engine binary SHA-256 $engineSha256 differs from the recorded ${manifest.engineSha256}"
        }
        val positions: List<CorpusPosition> = readJsonlGz(File(dir, POSITIONS))
        val queries: QuerySet = mapper.readValue(File(dir, QUERIES))
        val fenById = positions.associate { it.id to it.fen }
        check(queries.ids.map { fenById[it] } == queries.fens) { "queries.json ids and FENs disagree with $POSITIONS" }
        return LoadedDataset(positions, readJsonlGz(File(dir, DEPTH16)), queries, manifest)
    }

    fun verify(dir: File): DatasetManifest {
        val manifest: DatasetManifest = mapper.readValue(File(dir, MANIFEST))
        manifest.files.forEach { (name, expected) ->
            val file = File(dir, name)
            check(file.isFile) { "Dataset file $name is missing from $dir" }
            val actual = sha256(file)
            check(actual == expected) { "Dataset file $name has SHA-256 $actual, manifest says $expected" }
        }
        return manifest
    }

    fun sha256(file: File): String {
        val digest = MessageDigest.getInstance("SHA-256")
        file.inputStream().use { input ->
            val buffer = ByteArray(1 shl 16)
            while (true) {
                val read = input.read(buffer)
                if (read < 0) break
                digest.update(buffer, 0, read)
            }
        }
        return digest.digest().joinToString("") { "%02x".format(it) }
    }

    fun <T> writeJsonlGz(
        file: File,
        rows: List<T>,
    ) {
        // GZIPOutputStream writes a zero timestamp, so equal rows give equal bytes.
        GZIPOutputStream(file.outputStream()).bufferedWriter().use { out ->
            rows.forEach { out.write(lineMapper.writeValueAsString(it)).also { out.write("\n") } }
        }
    }

    inline fun <reified T> readJsonlGz(file: File): List<T> =
        GZIPInputStream(file.inputStream()).bufferedReader().useLines { lines ->
            lines.filter { it.isNotBlank() }.map { mapper.readValue<T>(it) }.toList()
        }
}
