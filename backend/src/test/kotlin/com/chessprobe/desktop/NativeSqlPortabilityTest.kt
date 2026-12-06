package com.chessprobe.desktop

import org.junit.jupiter.api.Test
import java.nio.file.Files
import java.nio.file.Paths
import kotlin.io.path.extension
import kotlin.io.path.readLines
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/**
 * Hand-written SQL in the application runs on PostgreSQL and on SQLite. Some PostgreSQL spellings do not fail
 * on SQLite but mean something else, so no test of behaviour would notice them: `CURRENT_TIMESTAMP` writes
 * text into columns that hold integer milliseconds, and a cast to `uuid` of anything but a bare parameter
 * stores a number. This reads the source and refuses those spellings outside comments.
 */
class NativeSqlPortabilityTest {
    private val traps =
        mapOf(
            "CURRENT_TIMESTAMP (text on SQLite; bind an Instant or use now())" to Regex("""\bCURRENT_TIMESTAMP\b"""),
            "interval arithmetic (PostgreSQL only; compute the instant in Kotlin)" to Regex("""\binterval\s+'""", RegexOption.IGNORE_CASE),
            "a :: cast (PostgreSQL only)" to
                Regex("""\w::(uuid|text|int|bigint|jsonb|timestamp|timestamptz|date|numeric|boolean)\b""", RegexOption.IGNORE_CASE),
            "a uuid cast of something other than one named parameter" to
                Regex("""CAST\(\s*(?!:\w+\s+AS\s+uuid)[^)]*\bAS\s+uuid""", RegexOption.IGNORE_CASE),
        )

    private fun isComment(line: String): Boolean = line.startsWith("*") || line.startsWith("//") || line.startsWith("/*")

    private fun trapsIn(line: String): List<String> =
        if (isComment(line)) {
            emptyList()
        } else {
            traps
                .filterValues {
                    it.containsMatchIn(line)
                }.keys
                .toList()
        }

    @Test
    fun `no hand-written sql uses a spelling that silently means something else on sqlite`() {
        val root = Paths.get("src/main/kotlin/com/chessprobe")
        assertTrue(Files.isDirectory(root), "run from the backend directory")
        val sources =
            Files.walk(root).use { files ->
                files.filter { it.extension == "kt" && !it.toString().replace('\\', '/').contains("/desktop/") }.toList()
            }
        val found =
            sources.flatMap { file ->
                file.readLines().flatMapIndexed { index, line -> trapsIn(line.trim()).map { "${root.relativize(file)}:${index + 1}: $it" } }
            }
        assertEquals(emptyList(), found)
    }
}
