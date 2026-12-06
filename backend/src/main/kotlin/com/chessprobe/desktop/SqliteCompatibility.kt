package com.chessprobe.desktop

import org.hibernate.community.dialect.SQLiteDialect
import org.hibernate.exception.ConstraintViolationException
import org.hibernate.exception.spi.SQLExceptionConversionDelegate
import org.hibernate.internal.util.JdbcExceptionHelper
import org.springframework.jdbc.datasource.DelegatingDataSource
import org.sqlite.Function
import org.sqlite.SQLiteConfig
import org.sqlite.SQLiteDataSource
import java.lang.reflect.InvocationTargetException
import java.lang.reflect.Proxy
import java.sql.Connection
import java.util.UUID

/**
 * Opens SQLite connections and makes the statements ChessProbe wrote for PostgreSQL run unchanged:
 *
 * - `gen_random_uuid()` is registered as a function returning a random UUID as text;
 * - `now()` is registered as a function returning the current time as epoch milliseconds, which is how
 *   instants are stored (see the header of `db/sqlite/V1__baseline.sql`);
 * - prepared statements pass through [SqliteSql.adapt].
 *
 * This sits below Hibernate so that it also covers plain JDBC, and so that Hibernate's single statement
 * inspector slot stays free.
 */
class SqliteConnectionSource(
    databaseFile: String,
    config: SQLiteConfig,
) : DelegatingDataSource(SQLiteDataSource(config).apply { url = "jdbc:sqlite:$databaseFile" }) {
    override fun getConnection(): Connection = adapt(super.getConnection())

    override fun getConnection(
        username: String,
        password: String,
    ): Connection = adapt(super.getConnection(username, password))

    private fun adapt(raw: Connection): Connection {
        registerFunctions(raw)
        val proxy =
            Proxy.newProxyInstance(Connection::class.java.classLoader, arrayOf(Connection::class.java)) { _, method, args ->
                val arguments = args ?: emptyArray()
                val sql = arguments.firstOrNull()
                if (method.name == "prepareStatement" && sql is String) arguments[0] = SqliteSql.adapt(sql)
                try {
                    method.invoke(raw, *arguments)
                } catch (wrapped: InvocationTargetException) {
                    throw wrapped.targetException
                }
            }
        return Connection::class.java.cast(proxy)
    }

    private fun registerFunctions(connection: Connection) {
        Function.create(
            connection,
            "gen_random_uuid",
            object : Function() {
                override fun xFunc() = result(UUID.randomUUID().toString())
            },
        )
        Function.create(
            connection,
            "now",
            object : Function() {
                override fun xFunc() = result(System.currentTimeMillis())
            },
        )
    }
}

/** Rewrites of PostgreSQL-flavoured SQL for SQLite. PostgreSQL never sees a rewritten statement. */
object SqliteSql {
    private val UUID_PARAMETER_CAST = Regex("""CAST\(\s*(\?\d*)\s+AS\s+uuid\s*\)""", RegexOption.IGNORE_CASE)
    private val ANY_UUID_CAST = Regex("""\bAS\s+uuid\b|::\s*uuid\b""", RegexOption.IGNORE_CASE)

    /**
     * Returns [sql] with `CAST(? AS uuid)` replaced by `?`. PostgreSQL needs that cast to type a nullable
     * parameter; SQLite reads `uuid` as a numeric type name and would turn the id into a number without any
     * error.
     *
     * @throws IllegalArgumentException if a cast to `uuid` of anything but a bare parameter remains. SQLite
     *   would run it and store a number; failing here keeps that from ever reaching a user's data.
     */
    fun adapt(sql: String): String {
        if (!sql.contains("uuid", ignoreCase = true)) return sql
        val adapted = UUID_PARAMETER_CAST.replace(sql, "$1")
        require(!ANY_UUID_CAST.containsMatchIn(adapted)) {
            "SQLite cannot run a cast to uuid (it would store a number). Cast a bare parameter or bind the id as text: $sql"
        }
        return adapted
    }
}

/**
 * Hibernate's community SQLite dialect, with one correction: a constraint failure (SQLite result code 19, in
 * any of its extended forms) is reported as a [ConstraintViolationException], which Spring turns into
 * `DataIntegrityViolationException`. The stock dialect leaves it as a generic JDBC error, and the services
 * rely on that exception type to recognise a lost race on a unique constraint.
 */
class ChessProbeSqliteDialect : SQLiteDialect() {
    override fun buildSQLExceptionConversionDelegate(): SQLExceptionConversionDelegate {
        val stock = super.buildSQLExceptionConversionDelegate()
        return SQLExceptionConversionDelegate { sqlException, message, sql ->
            if (JdbcExceptionHelper.extractErrorCode(sqlException) and PRIMARY_CODE_MASK == SQLITE_CONSTRAINT) {
                ConstraintViolationException(message, sqlException, sql, null as String?)
            } else {
                stock?.convert(sqlException, message, sql)
            }
        }
    }

    private companion object {
        const val SQLITE_CONSTRAINT = 19
        const val PRIMARY_CODE_MASK = 0xFF
    }
}
