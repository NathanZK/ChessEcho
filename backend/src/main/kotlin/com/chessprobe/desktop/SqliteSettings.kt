package com.chessprobe.desktop

import java.nio.file.Path

/**
 * The one place that switches ChessProbe onto SQLite. The desktop profile and the SQLite run of the
 * integration tests both take their settings from here, so the tests exercise the configuration that ships.
 */
object SqliteSettings {
    /** Classpath location of the SQLite migrations; the PostgreSQL ones stay in `db/migration`. */
    const val MIGRATION_LOCATION = "classpath:db/sqlite"

    /** Property that selects the database engine; only the value `sqlite` changes anything. */
    const val ENGINE_PROPERTY = "chessprobe.database.engine"

    /** Property holding the absolute path of the SQLite database file. */
    const val FILE_PROPERTY = "chessprobe.database.sqlite.file"

    /**
     * Spring properties for a database stored in [databaseFile] (created on first use): they enable
     * [SqliteDataSourceConfig], point Flyway at the SQLite migrations and select the Hibernate dialect.
     *
     * - Ids are stored as text so that they read the same in SQL, logs and backups.
     * - Hibernate gives its connection back after every transaction. Its default is to keep one connection for
     *   the life of the entity manager, which under open-session-in-view is the whole web request; a request
     *   that read first would then write on a connection from the read pool.
     */
    fun springProperties(databaseFile: Path): Map<String, Any> =
        mapOf(
            ENGINE_PROPERTY to "sqlite",
            FILE_PROPERTY to databaseFile.toAbsolutePath().toString(),
            "spring.jpa.database-platform" to ChessProbeSqliteDialect::class.java.name,
            "spring.jpa.properties.hibernate.type.preferred_uuid_jdbc_type" to "CHAR",
            "spring.jpa.properties.hibernate.connection.handling_mode" to "DELAYED_ACQUISITION_AND_RELEASE_AFTER_TRANSACTION",
            "spring.flyway.locations" to MIGRATION_LOCATION,
        )
}
