package com.chessprobe.desktop

import org.flywaydb.core.Flyway
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.assertThrows
import org.junit.jupiter.api.io.TempDir
import org.sqlite.SQLiteConfig
import java.nio.file.Files
import java.nio.file.Path
import javax.sql.DataSource
import kotlin.test.assertContains
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/** [DesktopMigration] against a real SQLite file and real Flyway migrations written into a temporary folder. */
class DesktopMigrationTest {
    @TempDir
    lateinit var temp: Path

    private val database: Path get() = temp.resolve("chessprobe.db")
    private val backups: Path get() = temp.resolve("backups")
    private val migrations: Path get() = temp.resolve("migrations")

    private fun dataSource(): DataSource = SqliteConnectionSource(database.toString(), SQLiteConfig())

    private fun flyway(): Flyway =
        Flyway
            .configure()
            .dataSource(dataSource())
            .locations("filesystem:$migrations")
            .load()

    private fun write(
        name: String,
        sql: String,
    ) {
        Files.createDirectories(migrations)
        Files.writeString(migrations.resolve(name), sql)
    }

    private fun <T : Any> query(
        sql: String,
        read: (java.sql.ResultSet) -> T,
    ): T {
        val firstRow =
            org.springframework.jdbc.core.ResultSetExtractor { rows ->
                rows.next()
                read(rows)
            }
        return org.springframework.jdbc.core
            .JdbcTemplate(dataSource())
            .query(sql, firstRow) ?: error("no result for $sql")
    }

    private fun backupFiles(): List<Path> = if (Files.isDirectory(backups)) Files.list(backups).use { it.toList() } else emptyList()

    private fun installVersionOne() {
        write("V1__games.sql", "CREATE TABLE game (id INTEGER PRIMARY KEY, pgn TEXT NOT NULL); INSERT INTO game (pgn) VALUES ('1. e4 e5');")
        DesktopMigration(database, backups).migrate(flyway())
    }

    @Test
    fun `a new database is migrated without a backup`() {
        installVersionOne()
        assertEquals("1. e4 e5", query("SELECT pgn FROM game") { it.getString(1) })
        assertTrue(backupFiles().isEmpty())
    }

    @Test
    fun `an upgrade is preceded by a backup holding the data as it was`() {
        installVersionOne()
        write("V2__rating.sql", "ALTER TABLE game ADD COLUMN rating INTEGER; UPDATE game SET rating = 1500;")
        DesktopMigration(database, backups).migrate(flyway())

        assertEquals(1500, query("SELECT rating FROM game") { it.getInt(1) })
        val backup = backupFiles().single()
        assertContains(backup.fileName.toString(), "before-v2")
        val columns =
            SqliteConnectionSource(backup.toString(), SQLiteConfig()).connection.use { c ->
                c.createStatement().use { s ->
                    s.executeQuery("SELECT group_concat(name) FROM pragma_table_info('game')").use {
                        it.next()
                        it.getString(1)
                    }
                }
            }
        assertEquals("id,pgn", columns, "the backup predates the upgrade")
    }

    @Test
    fun `a failed upgrade puts the data back and says so`() {
        installVersionOne()
        // Two migrations: the first succeeds and commits, the second fails. Without the restore the database
        // would be left at version 2, which the previous application version could no longer open.
        write("V2__rating.sql", "ALTER TABLE game ADD COLUMN rating INTEGER;")
        write("V3__broken.sql", "DELETE FROM game; INSERT INTO no_such_table VALUES (1);")

        val failure = assertThrows<DesktopFatalException> { DesktopMigration(database, backups).migrate(flyway()) }
        assertContains(failure.message.orEmpty(), "put back as it was")

        assertEquals("1. e4 e5", query("SELECT pgn FROM game") { it.getString(1) }, "the user's row survived")
        assertEquals("id,pgn", query("SELECT group_concat(name) FROM pragma_table_info('game')") { it.getString(1) })
        assertEquals(1, query("SELECT count(*) FROM flyway_schema_history WHERE success = 1") { it.getInt(1) })
        assertEquals(1, backupFiles().size)
    }

    @Test
    fun `a database from a newer version is refused untouched`() {
        installVersionOne()
        write("V2__rating.sql", "ALTER TABLE game ADD COLUMN rating INTEGER;")
        DesktopMigration(database, backups).migrate(flyway())
        Files.delete(migrations.resolve("V2__rating.sql"))

        val failure = assertThrows<DesktopFatalException> { DesktopMigration(database, backups).migrate(flyway()) }
        assertContains(failure.message.orEmpty(), "newer version")
        assertEquals(2, query("SELECT count(*) FROM flyway_schema_history") { it.getInt(1) })
    }

    @Test
    fun `rebuilding a table to change a constraint keeps the rows that refer to it`() {
        installVersionOne()
        write(
            "V2__moves.sql",
            "CREATE TABLE move (id INTEGER PRIMARY KEY, game_id INTEGER NOT NULL REFERENCES game (id) ON DELETE CASCADE, san TEXT);" +
                " INSERT INTO move (game_id, san) VALUES (1, 'e4'), (1, 'e5');",
        )
        DesktopMigration(database, backups).migrate(flyway())
        // The documented way to change a constraint in SQLite. With foreign keys enforced, DROP TABLE game
        // would cascade and delete both moves while the migration reported success.
        write(
            "V3__rebuild_game.sql",
            "CREATE TABLE game_rebuilt (id INTEGER PRIMARY KEY, pgn TEXT NOT NULL CHECK (length(pgn) > 0));" +
                " INSERT INTO game_rebuilt SELECT id, pgn FROM game; DROP TABLE game; ALTER TABLE game_rebuilt RENAME TO game;",
        )
        DesktopMigration(database, backups).migrate(flyway())

        assertEquals(2, query("SELECT count(*) FROM move") { it.getInt(1) }, "the child rows survived the rebuild")
        assertEquals(1, query("SELECT count(*) FROM game") { it.getInt(1) })
        val enforced = SqliteConnectionSource(database.toString(), SQLiteConfig().apply { enforceForeignKeys(true) })
        val stillReferenced =
            runCatching {
                enforced.connection.use {
                    it.createStatement().use { s ->
                        s.executeUpdate("INSERT INTO move (game_id, san) VALUES (99, 'd4')")
                    }
                }
            }
        assertTrue(stillReferenced.isFailure, "the foreign key still points at the rebuilt table")
    }

    @Test
    fun `a migration that leaves rows pointing at nothing is rolled back`() {
        installVersionOne()
        write(
            "V2__moves.sql",
            "CREATE TABLE move (id INTEGER PRIMARY KEY, game_id INTEGER NOT NULL REFERENCES game (id), san TEXT);" +
                " INSERT INTO move (game_id, san) VALUES (1, 'e4');",
        )
        DesktopMigration(database, backups).migrate(flyway())
        write("V3__orphans.sql", "DELETE FROM game;")

        val failure = assertThrows<DesktopFatalException> { DesktopMigration(database, backups).migrate(flyway()) }
        assertContains(failure.message.orEmpty(), "put back as it was")
        assertEquals(1, query("SELECT count(*) FROM game") { it.getInt(1) }, "the game the move refers to is back")
        assertEquals(2, query("SELECT count(*) FROM flyway_schema_history WHERE success = 1") { it.getInt(1) })
    }

    @Test
    fun `a database whose migrations were edited after it was created is refused with a reason, untouched`() {
        installVersionOne()
        write("V1__games.sql", "CREATE TABLE game (id INTEGER PRIMARY KEY, pgn TEXT NOT NULL); CREATE INDEX idx_game_pgn ON game (pgn);")

        val failure = assertThrows<DesktopFatalException> { DesktopMigration(database, backups).migrate(flyway()) }
        assertContains(failure.message.orEmpty(), "does not recognise")
        assertContains(failure.message.orEmpty(), "Nothing was changed")
        assertEquals("1. e4 e5", query("SELECT pgn FROM game") { it.getString(1) })
    }

    @Test
    fun `only the newest backups are kept`() {
        installVersionOne()
        Files.createDirectories(backups)
        repeat(DesktopMigration.KEPT_BACKUPS + 2) { Files.writeString(backups.resolve("chessprobe-2000010$it-000000-before-v9.db"), "old") }
        write("V2__rating.sql", "ALTER TABLE game ADD COLUMN rating INTEGER;")
        DesktopMigration(database, backups).migrate(flyway())

        val kept = backupFiles().map { it.fileName.toString() }.sorted()
        assertEquals(DesktopMigration.KEPT_BACKUPS, kept.size)
        assertTrue(kept.last().contains("before-v2"), "the backup just taken is among those kept: $kept")
    }
}
