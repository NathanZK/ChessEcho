package com.chessprobe.desktop

import org.flywaydb.core.Flyway
import org.flywaydb.core.api.FlywayException
import org.flywaydb.core.api.MigrationState
import org.flywaydb.core.api.exception.FlywayValidateException
import org.slf4j.LoggerFactory
import org.springframework.beans.factory.annotation.Value
import org.springframework.boot.autoconfigure.flyway.FlywayMigrationStrategy
import org.springframework.context.annotation.Bean
import org.springframework.context.annotation.Configuration
import org.springframework.context.annotation.Profile
import org.sqlite.SQLiteConfig
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.Paths
import java.time.LocalDateTime
import java.time.format.DateTimeFormatter
import javax.sql.DataSource
import kotlin.io.path.name

/** Replaces Flyway's plain `migrate()` with [DesktopMigration] under the `desktop` profile. */
@Configuration(proxyBeanMethods = false)
@Profile(DesktopEnvironmentPostProcessor.PROFILE)
class DesktopMigrationConfig {
    /** The strategy Spring Boot calls in place of `Flyway.migrate()`. */
    @Bean
    fun desktopMigrationStrategy(
        @Value("\${${DesktopEnvironmentPostProcessor.DATA_DIR_PROPERTY}}") dataDirectory: String,
        @Value("\${${SqliteSettings.FILE_PROPERTY}}") databaseFile: String,
    ): FlywayMigrationStrategy {
        val backups = Paths.get(dataDirectory, DesktopEnvironmentPostProcessor.BACKUP_DIRECTORY)
        return FlywayMigrationStrategy { flyway -> DesktopMigration(Paths.get(databaseFile), backups).migrate(flyway) }
    }
}

/**
 * Applies schema migrations to a user's only copy of their data without putting it at risk.
 *
 * - A database last written by a newer ChessProbe, or whose applied migrations do not match the ones in this
 *   version, is refused untouched, with a message that says which.
 * - Before an existing database is upgraded, a consistent copy is written to [backupDirectory].
 * - Migrations run on their own connection with foreign-key enforcement off, and the whole database is
 *   checked for dangling references afterwards. SQLite can only change a constraint by rebuilding the table
 *   (create the new one, copy, drop the old, rename); with enforcement on, dropping the old table would
 *   delete every row that refers to it through `ON DELETE CASCADE`, silently and inside a migration that
 *   then reports success.
 * - If the upgrade fails, or leaves a dangling reference, the database is restored from the copy and start-up
 *   stops with a message saying so.
 * - The newest [KEPT_BACKUPS] copies are kept.
 *
 * A new, empty database is migrated directly: there is nothing to protect.
 */
class DesktopMigration(
    private val databaseFile: Path,
    private val backupDirectory: Path,
) {
    private val log = LoggerFactory.getLogger(DesktopMigration::class.java)

    /**
     * Migrates the database as described on the class, using [flyway]'s configuration.
     *
     * @throws DesktopFatalException when the database is refused, or an upgrade failed and was rolled back.
     */
    fun migrate(flyway: Flyway) {
        val migration = withoutForeignKeys(flyway)
        val info = migration.info()
        if (info.all().any { it.state == MigrationState.FUTURE_SUCCESS || it.state == MigrationState.FUTURE_FAILED }) {
            throw DesktopFatalException(
                "Your ChessProbe data was last used by a newer version of ChessProbe. Install the latest version to open it.",
            )
        }
        val pending = info.pending()
        val backup = if (info.applied().isEmpty() || pending.isEmpty()) null else backUp("before-v${pending.last().version}")
        try {
            migration.migrate()
            requireNoDanglingReferences()
        } catch (mismatch: FlywayValidateException) {
            // Validation runs before anything is changed.
            log.error("The database does not match this version's migrations", mismatch)
            throw DesktopFatalException(
                "This version of ChessProbe cannot open your data: it was created by a build whose data format " +
                    "this version does not recognise. Nothing was changed. Install the latest version of ChessProbe.",
                mismatch,
            )
        } catch (failure: FlywayException) {
            throw restored(backup, failure)
        } catch (failure: IllegalStateException) {
            throw restored(backup, failure)
        }
        if (backup != null) prune()
    }

    // A dedicated, unpooled connection source: foreign_keys cannot be switched inside the transaction Flyway
    // opens, and the application's pools must keep enforcement on.
    private fun withoutForeignKeys(flyway: Flyway): Flyway {
        val config = SQLiteConfig()
        config.enforceForeignKeys(false)
        config.busyTimeout = SqliteDataSourceConfig.BUSY_TIMEOUT_MS
        return Flyway
            .configure()
            .configuration(flyway.configuration)
            .dataSource(SqliteConnectionSource(databaseFile.toString(), config))
            .load()
    }

    private fun source(): DataSource = SqliteConnectionSource(databaseFile.toString(), SQLiteConfig())

    private fun requireNoDanglingReferences() {
        val violations =
            source().connection.use { connection ->
                connection.createStatement().use { statement ->
                    statement.executeQuery("PRAGMA foreign_key_check").use { rows ->
                        generateSequence { if (rows.next()) "${rows.getString(1)} -> ${rows.getString(3)}" else null }.toList()
                    }
                }
            }
        check(violations.isEmpty()) {
            "The migration left ${violations.size} row(s) referring to rows that no longer exist: ${violations.distinct().take(
                MAX_REPORTED,
            )}"
        }
    }

    private fun restored(
        backup: Path?,
        failure: Exception,
    ): Exception {
        if (backup == null) return failure
        log.error("Schema upgrade failed; restoring {}", backup, failure)
        // The JDBC driver's online restore: copies the backup over the live database through SQLite's backup API.
        source().connection.use { it.createStatement().use { s -> s.executeUpdate("restore from ${literal(backup)}") } }
        return DesktopFatalException(
            "An update to your ChessProbe data could not be applied, so your data was put back as it was. " +
                "Install the previous version of ChessProbe to keep working, and report this problem.",
            failure,
        )
    }

    private fun backUp(label: String): Path {
        Files.createDirectories(backupDirectory)
        val file = backupDirectory.resolve("chessprobe-${LocalDateTime.now().format(STAMP)}-$label.db")
        // VACUUM INTO writes a consistent copy even with the write-ahead log in use.
        source().connection.use { it.createStatement().use { s -> s.execute("VACUUM INTO ${literal(file)}") } }
        log.info("Backed up the database to {} before upgrading", file)
        return file
    }

    private fun prune() {
        Files.list(backupDirectory).use { files ->
            files
                .filter { it.name.startsWith("chessprobe-") && it.name.endsWith(".db") }
                .sorted(Comparator.comparing<Path, String> { it.name }.reversed())
                .skip(KEPT_BACKUPS.toLong())
                .forEach(Files::deleteIfExists)
        }
    }

    private fun literal(path: Path): String = "'" + path.toAbsolutePath().toString().replace("'", "''") + "'"

    /** How many backups are kept, and how they are named. */
    companion object {
        /** Number of pre-upgrade backups kept in the backup directory. */
        const val KEPT_BACKUPS = 5

        private const val MAX_REPORTED = 5
        private val STAMP = DateTimeFormatter.ofPattern("yyyyMMdd-HHmmss")
    }
}
