package com.chessprobe.desktop

import com.zaxxer.hikari.HikariConfig
import com.zaxxer.hikari.HikariDataSource
import org.springframework.beans.factory.annotation.Value
import org.springframework.beans.factory.config.BeanPostProcessor
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty
import org.springframework.context.annotation.Bean
import org.springframework.context.annotation.Configuration
import org.springframework.jdbc.datasource.LazyConnectionDataSourceProxy
import org.springframework.jdbc.datasource.lookup.AbstractRoutingDataSource
import org.springframework.orm.jpa.AbstractEntityManagerFactoryBean
import org.springframework.orm.jpa.vendor.HibernateJpaDialect
import org.springframework.transaction.TransactionDefinition
import org.springframework.transaction.support.DelegatingTransactionDefinition
import org.springframework.transaction.support.TransactionSynchronizationManager
import org.sqlite.SQLiteConfig
import java.sql.Connection
import javax.sql.DataSource

/**
 * The SQLite datasource, present only when `chessprobe.database.engine=sqlite` (the desktop profile and the
 * SQLite test run). The web application's PostgreSQL datasource is untouched.
 *
 * SQLite allows one writer at a time. A transaction that reads and then writes fails immediately ("database is
 * locked") if another connection committed in between, and no timeout helps. So transactions are routed by
 * what Spring already knows about them:
 *
 * - a transaction marked `readOnly = true` uses the read pool: ordinary deferred transactions on connections
 *   that refuse writes (`query_only`). In WAL mode readers never wait for the writer.
 * - every other transaction uses the write pool, whose transactions take the write lock when they begin
 *   (`BEGIN IMMEDIATE`) and wait up to [BUSY_TIMEOUT_MS] for it. Nothing can commit underneath them.
 * - statements outside any transaction run on the write pool in auto-commit mode.
 */
@Configuration(proxyBeanMethods = false)
@ConditionalOnProperty(name = [SqliteSettings.ENGINE_PROPERTY], havingValue = "sqlite")
class SqliteDataSourceConfig {
    /** The routing datasource described on the class; closing it closes both pools. */
    @Bean(destroyMethod = "close")
    fun dataSource(
        @Value("\${${SqliteSettings.FILE_PROPERTY}}") databaseFile: String,
    ): DataSource = RoutingSqliteDataSource(databaseFile)

    /** Pool sizes, the time a writer waits for the write lock, and the JPA dialect hook. */
    companion object {
        /**
         * Gives the entity manager factory [SqliteJpaDialect] before it initialises. Static so that it is
         * registered before the factory bean is created.
         */
        @Bean
        @JvmStatic
        fun sqliteJpaDialectInstaller(): BeanPostProcessor =
            object : BeanPostProcessor {
                override fun postProcessBeforeInitialization(
                    bean: Any,
                    beanName: String,
                ): Any {
                    if (bean is AbstractEntityManagerFactoryBean) bean.jpaDialect = SqliteJpaDialect()
                    return bean
                }
            }

        /** How long a write transaction waits for the single write lock before failing, in milliseconds. */
        const val BUSY_TIMEOUT_MS = 30_000

        internal const val WRITE_POOL_SIZE = 4
        internal const val READ_POOL_SIZE = 8
    }
}

/**
 * Hands out connections lazily, so the pool is chosen at the first statement, after Spring has recorded
 * whether the transaction is read-only. See [SqliteDataSourceConfig] for the routing rule.
 */
class RoutingSqliteDataSource(
    databaseFile: String,
) : LazyConnectionDataSourceProxy(),
    AutoCloseable {
    // The write pool opens first: it creates the file and switches it to WAL before any reader connects.
    private val writePool = pool(databaseFile, "chessprobe-sqlite-write", SqliteDataSourceConfig.WRITE_POOL_SIZE, readOnly = false)
    private val readPool = pool(databaseFile, "chessprobe-sqlite-read", SqliteDataSourceConfig.READ_POOL_SIZE, readOnly = true)

    init {
        val routing =
            object : AbstractRoutingDataSource() {
                override fun determineCurrentLookupKey(): Any =
                    if (TransactionSynchronizationManager.isCurrentTransactionReadOnly()) READ else WRITE
            }
        routing.setTargetDataSources(mapOf<Any, Any>(READ to readPool, WRITE to writePool))
        routing.setDefaultTargetDataSource(writePool)
        routing.afterPropertiesSet()
        // Given explicitly so the proxy does not borrow a connection just to ask for them.
        setDefaultAutoCommit(true)
        setDefaultTransactionIsolation(Connection.TRANSACTION_SERIALIZABLE)
        setTargetDataSource(routing)
        afterPropertiesSet()
    }

    /** Closes both pools; SQLite checkpoints the write-ahead log when its last connection closes. */
    override fun close() {
        readPool.close()
        writePool.close()
    }

    private fun pool(
        databaseFile: String,
        name: String,
        size: Int,
        readOnly: Boolean,
    ): HikariDataSource {
        val sqlite = SQLiteConfig()
        sqlite.setJournalMode(SQLiteConfig.JournalMode.WAL)
        sqlite.setSynchronous(SQLiteConfig.SynchronousMode.NORMAL)
        // Off by default in SQLite and set per connection.
        sqlite.enforceForeignKeys(true)
        sqlite.busyTimeout = SqliteDataSourceConfig.BUSY_TIMEOUT_MS
        if (!readOnly) sqlite.transactionMode = SQLiteConfig.TransactionMode.IMMEDIATE

        val config = HikariConfig()
        config.poolName = name
        config.dataSource = SqliteConnectionSource(databaseFile, sqlite)
        config.maximumPoolSize = size
        config.minimumIdle = 1
        if (readOnly) config.connectionInitSql = "PRAGMA query_only = true"
        return HikariDataSource(config)
    }

    private companion object {
        const val READ = "read"
        const val WRITE = "write"
    }
}

/**
 * Accepts the isolation levels the services ask for instead of rejecting them. SQLite has one isolation level:
 * a write transaction holds the only write lock and a read transaction sees one snapshot, which is at least as
 * strict as the `READ_COMMITTED` and `REPEATABLE_READ` the code requests for PostgreSQL. Spring's dialect would
 * otherwise refuse any explicit level once connections are released after each transaction.
 */
class SqliteJpaDialect : HibernateJpaDialect() {
    override fun beginTransaction(
        entityManager: jakarta.persistence.EntityManager,
        definition: TransactionDefinition,
    ): Any {
        val effective =
            if (definition.isolationLevel == TransactionDefinition.ISOLATION_DEFAULT) {
                definition
            } else {
                object : DelegatingTransactionDefinition(definition) {
                    override fun getIsolationLevel(): Int = TransactionDefinition.ISOLATION_DEFAULT
                }
            }
        return super.beginTransaction(entityManager, effective)
    }
}
