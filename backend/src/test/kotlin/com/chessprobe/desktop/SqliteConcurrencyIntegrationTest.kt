package com.chessprobe.desktop

import com.chessprobe.AbstractIntegrationTest
import com.chessprobe.domain.AppUser
import com.chessprobe.domain.EngineAnalysis
import com.chessprobe.domain.Position
import com.chessprobe.repository.EngineAnalysisRepository
import com.chessprobe.repository.PositionRepository
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.assertThrows
import org.junit.jupiter.api.condition.EnabledIfSystemProperty
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.dao.DataIntegrityViolationException
import org.springframework.transaction.support.TransactionTemplate
import java.util.UUID
import java.util.concurrent.Callable
import java.util.concurrent.CyclicBarrier
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/**
 * SQLite has one writer at a time. These tests hold the application's datasource to the property the desktop
 * build depends on: concurrent transactions wait for each other and none of them fails. Runs only in the
 * `sqliteTest` task.
 */
@EnabledIfSystemProperty(named = "chessprobe.test.database", matches = "sqlite")
class SqliteConcurrencyIntegrationTest : AbstractIntegrationTest() {
    @Autowired
    private lateinit var positionRepository: PositionRepository

    @Autowired
    private lateinit var engineAnalysisRepository: EngineAnalysisRepository

    @Test
    fun `transactions that read and then write never fail when they overlap`() {
        val tag = UUID.randomUUID().toString().take(8)
        val workers = 8
        val rounds = 40
        val pool = Executors.newFixedThreadPool(workers + 2)
        val start = CyclicBarrier(workers + 2)
        val readOnly = TransactionTemplate(requireNotNull(transactionTemplate.transactionManager)).apply { isReadOnly = true }
        try {
            // The hazardous shape: read first, write later, while other transactions commit in between.
            val writers =
                (0 until workers).map { worker ->
                    pool.submit(
                        Callable {
                            start.await(30, TimeUnit.SECONDS)
                            repeat(rounds) { round ->
                                transactionTemplate.executeWithoutResult {
                                    appUserRepository.count()
                                    appUserRepository.saveAndFlush(AppUser(email = "w$worker-r$round-$tag@example.com"))
                                }
                            }
                        },
                    )
                }
            val readers =
                (0 until 2).map {
                    pool.submit(
                        Callable {
                            start.await(30, TimeUnit.SECONDS)
                            repeat(rounds * 4) { readOnly.execute { appUserRepository.count() } }
                        },
                    )
                }
            (writers + readers).forEach { it.get(120, TimeUnit.SECONDS) }
        } finally {
            pool.shutdownNow()
        }
        val stored = jdbcTemplate.queryForObject("SELECT count(*) FROM app_user WHERE email LIKE ?", Int::class.java, "%-$tag@example.com")
        assertEquals(workers * rounds, stored)
        jdbcTemplate.update("DELETE FROM app_user WHERE email LIKE ?", "%-$tag@example.com")
    }

    @Test
    fun `a write waits for a long write transaction instead of failing`() {
        val tag = UUID.randomUUID().toString().take(8)
        val pool = Executors.newFixedThreadPool(2)
        val holding = java.util.concurrent.CountDownLatch(1)
        try {
            val long =
                pool.submit(
                    Callable {
                        transactionTemplate.executeWithoutResult {
                            appUserRepository.saveAndFlush(AppUser(email = "long-$tag@example.com"))
                            holding.countDown()
                            Thread.sleep(1500)
                        }
                    },
                )
            assertTrue(holding.await(30, TimeUnit.SECONDS))
            val startedAt = System.nanoTime()
            val waited =
                pool.submit(
                    Callable {
                        transactionTemplate.executeWithoutResult {
                            appUserRepository.saveAndFlush(
                                AppUser(email = "short-$tag@example.com"),
                            )
                        }
                    },
                )
            waited.get(60, TimeUnit.SECONDS)
            long.get(60, TimeUnit.SECONDS)
            assertTrue(TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - startedAt) >= 1000, "the second writer waited for the first")
        } finally {
            pool.shutdownNow()
        }
        assertEquals(
            2,
            jdbcTemplate.queryForObject("SELECT count(*) FROM app_user WHERE email LIKE ?", Int::class.java, "%-$tag@example.com"),
        )
        jdbcTemplate.update("DELETE FROM app_user WHERE email LIKE ?", "%-$tag@example.com")
    }

    @Test
    fun `a second analysis of one position is reported as the unique violation the engine service recovers from`() {
        // EngineAnalysisService treats a lost race to store a position's analysis as resolved only when it
        // recognises this exact failure. On SQLite that rests on two things checked here: the dialect reports a
        // constraint failure as DataIntegrityViolationException, and the driver's message names the column.
        val position = positionRepository.saveAndFlush(Position(hash = "race-${UUID.randomUUID()}", fen = "8/8/8/8/8/8/8/K6k w - - 0 1"))
        engineAnalysisRepository.saveAndFlush(EngineAnalysis(position = position, depth = 16, bestMove = null))
        val failure =
            assertThrows<DataIntegrityViolationException> {
                engineAnalysisRepository.saveAndFlush(EngineAnalysis(position = position, depth = 16, bestMove = null))
            }
        val messages = generateSequence<Throwable>(failure) { it.cause.takeIf { cause -> cause !== it } }.mapNotNull { it.message }.toList()
        assertTrue(
            messages.any { "UNIQUE constraint failed: engine_analysis.position_id" in it },
            "the message EngineAnalysisService looks for: $messages",
        )
        jdbcTemplate.update("DELETE FROM engine_analysis WHERE position_id = ?", position.id.toString())
        jdbcTemplate.update("DELETE FROM position WHERE id = ?", position.id.toString())
    }

    @Test
    fun `a read-only transaction cannot write`() {
        val readOnly = TransactionTemplate(requireNotNull(transactionTemplate.transactionManager)).apply { isReadOnly = true }
        val failure =
            runCatching {
                readOnly.executeWithoutResult {
                    jdbcTemplate.update("INSERT INTO app_user (id, email) VALUES (?, ?)", UUID.randomUUID().toString(), "ro@example.com")
                }
            }.exceptionOrNull()
        assertTrue(failure != null, "a write on the read pool must be refused, not silently allowed")
        assertEquals(0, jdbcTemplate.queryForObject("SELECT count(*) FROM app_user WHERE email = 'ro@example.com'", Int::class.java))
    }
}
