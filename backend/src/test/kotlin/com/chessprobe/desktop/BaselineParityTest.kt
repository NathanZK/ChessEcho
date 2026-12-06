package com.chessprobe.desktop

import org.junit.jupiter.api.Test
import org.springframework.core.io.support.PathMatchingResourcePatternResolver
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/**
 * The web application's PostgreSQL migrations and the desktop build's SQLite migrations describe the same
 * schema. Both sets are read in full and reduced to what each table, column, index and trigger means, with the
 * documented differences in spelling (types, id defaults, the id form check, the coalesce index) removed. A
 * change made to one engine and not the other fails here: a column, its nullability or default, a foreign key
 * or its delete rule, a CHECK, a unique constraint, an index's uniqueness, columns or condition, a trigger.
 */
class BaselineParityTest {
    private fun migrations(location: String): String {
        val files = PathMatchingResourcePatternResolver().getResources("classpath:$location/V*.sql").sortedBy { it.filename }
        assertTrue(files.isNotEmpty(), "no migrations under $location")
        return files.joinToString("\n") { file -> file.inputStream.bufferedReader().readText() }.lines().joinToString("\n") {
            it.substringBefore("--")
        }
    }

    private val postgres = migrations("db/migration")
    private val sqlite = migrations("db/sqlite")

    private data class Table(
        val columns: Map<String, String>,
        val constraints: List<String>,
        val checks: Int,
    )

    private fun squash(text: String): String = text.replace(Regex("\\s+"), " ").trim()

    /** Splits a table body on the commas that separate its entries, not the ones inside parentheses. */
    private fun entries(body: String): List<String> {
        val parts = mutableListOf<String>()
        var depth = 0
        val current = StringBuilder()
        for (character in body) {
            when {
                character == '(' -> depth++
                character == ')' -> depth--
            }
            if (character == ',' && depth == 0) {
                parts += current.toString()
                current.clear()
            } else {
                current.append(character)
            }
        }
        parts += current.toString()
        return parts.map(::squash).filter { it.isNotEmpty() }
    }

    private fun column(definition: String): String {
        val upper = definition.uppercase()
        val reference = Regex("""REFERENCES\s+(\w+)""", RegexOption.IGNORE_CASE).find(definition)?.groupValues?.get(1)
        val onDelete = Regex("""ON DELETE (CASCADE|SET NULL|NO ACTION)""", RegexOption.IGNORE_CASE).find(definition)?.groupValues?.get(1)
        return listOf(
            if ("PRIMARY KEY" in upper) "pk" else "",
            if ("NOT NULL" in upper || "PRIMARY KEY" in upper) "not-null" else "nullable",
            if (Regex("""\bUNIQUE\b""").containsMatchIn(upper)) "unique" else "",
            if ("DEFAULT" in upper) "default" else "",
            reference?.let { "-> $it on delete ${onDelete?.uppercase() ?: "NO ACTION"}" } ?: "",
        ).filter { it.isNotEmpty() }.joinToString(" ")
    }

    private fun tables(sql: String): Map<String, Table> {
        val added =
            Regex("""ALTER TABLE (\w+)\s+ADD COLUMN ([^;]+);""", RegexOption.IGNORE_CASE)
                .findAll(sql)
                .groupBy({ it.groupValues[1] }, { squash(it.groupValues[2]) })
        return Regex("""CREATE TABLE (\w+)\s*\((.*?)\n\);""", RegexOption.DOT_MATCHES_ALL).findAll(sql).associate { match ->
            val name = match.groupValues[1]
            val all = entries(match.groupValues[2]) + added[name].orEmpty()
            val (constraints, columns) = all.partition { TABLE_LEVEL.containsMatchIn(it) }
            val checks = Regex("""\bCHECK\s*\(""", RegexOption.IGNORE_CASE).findAll(all.joinToString(" ")).count()
            val idFormChecks = all.count { ID_FORM_CHECK in it }
            name to
                Table(
                    columns = columns.associate { it.substringBefore(' ') to column(it) }.toSortedMap(),
                    constraints =
                        constraints
                            .filterNot {
                                it.uppercase().startsWith("CHECK") ||
                                    Regex("""^CONSTRAINT \w+ CHECK""", RegexOption.IGNORE_CASE).containsMatchIn(it)
                            }.map { squash(it).lowercase().replace(" ", "") }
                            .sorted(),
                    checks = checks - idFormChecks,
                )
        }
    }

    private fun indexes(sql: String): List<String> =
        Regex(
            """CREATE (UNIQUE )?INDEX (\w+)\s+ON (\w+)\s*\((.*?)\)\s*(NULLS NOT DISTINCT)?\s*(WHERE [^;]+)?;""",
            RegexOption.DOT_MATCHES_ALL,
        ).findAll(sql)
            .map { match ->
                val (unique, name, table, columns, _, where) = match.destructured
                val keys = squash(columns).lowercase().replace("coalesce(app_user_id, '')", "app_user_id")
                val condition = squash(where).lowercase().replace("(", "").replace(")", "")
                "$name on $table ($keys)${if (unique.isNotEmpty()) " unique" else ""} $condition".trim()
            }.sorted()
            .toList()

    private fun names(
        sql: String,
        pattern: String,
    ): List<String> =
        Regex(pattern)
            .findAll(sql)
            .map { it.groupValues[1] }
            .sorted()
            .toList()

    @Test
    fun `both engines have the same tables, with the same columns, nullability, defaults and foreign keys`() {
        val expected = tables(postgres)
        assertTrue(expected.size >= 20, "the parser found the PostgreSQL tables: ${expected.keys}")
        val actual = tables(sqlite)
        assertEquals(expected.keys, actual.keys)
        for ((name, table) in expected) {
            assertEquals(table.columns, actual.getValue(name).columns, "columns of $name")
            assertEquals(table.constraints, actual.getValue(name).constraints, "table constraints of $name")
            assertEquals(table.checks, actual.getValue(name).checks, "number of CHECK constraints on $name")
        }
    }

    @Test
    fun `both engines have the same indexes, with the same uniqueness, columns and condition`() {
        val expected = indexes(postgres)
        assertTrue(expected.size >= 40, "the parser found the PostgreSQL indexes")
        assertTrue(expected.any { " unique " in "$it " }, "uniqueness is part of what is compared")
        assertEquals(expected, indexes(sqlite))
    }

    @Test
    fun `both engines have the same named constraints and triggers`() {
        for (pattern in listOf("""CONSTRAINT (\w+)""", """CREATE TRIGGER (\w+)""")) {
            val expected = names(postgres, pattern)
            assertTrue(expected.isNotEmpty(), pattern)
            assertEquals(expected, names(sqlite, pattern), pattern)
        }
    }

    @Test
    fun `a primary key cannot be null or malformed on sqlite`() {
        // SQLite accepts NULL in a non-integer PRIMARY KEY unless the column says NOT NULL.
        val keys = Regex("""\n\s+(\w+)\s+CHAR\(36\) PRIMARY KEY([^,\n]*)""").findAll(sqlite).toList()
        assertTrue(keys.size >= 20, "found the primary keys")
        for (key in keys) {
            assertTrue("NOT NULL" in key.groupValues[2], "${key.groupValues[1]} primary key must say NOT NULL: ${key.value.trim()}")
        }
    }

    private companion object {
        val TABLE_LEVEL = Regex("""^(CONSTRAINT|PRIMARY KEY|FOREIGN KEY|UNIQUE|CHECK)\b""", RegexOption.IGNORE_CASE)
        const val ID_FORM_CHECK = "CHECK (length(id) = 36 AND id = lower(id))"
    }
}
