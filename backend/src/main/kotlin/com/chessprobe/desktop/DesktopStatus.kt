package com.chessprobe.desktop

import com.chessprobe.ChessProbeApplication
import com.chessprobe.config.StockfishProperties
import com.chessprobe.service.StockfishExecutableResolver
import org.slf4j.LoggerFactory
import org.springframework.boot.context.event.ApplicationReadyEvent
import org.springframework.context.annotation.Profile
import org.springframework.context.event.EventListener
import org.springframework.http.HttpStatus
import org.springframework.http.ResponseEntity
import org.springframework.jdbc.core.JdbcTemplate
import org.springframework.stereotype.Component
import org.springframework.web.bind.annotation.GetMapping
import org.springframework.web.bind.annotation.RequestMapping
import org.springframework.web.bind.annotation.RestController
import java.io.IOException
import java.sql.Timestamp
import java.time.Duration
import java.time.Instant
import java.util.concurrent.CompletableFuture
import java.util.concurrent.ExecutionException
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException

/**
 * Whether the bundled chess engine works.
 *
 * @property available `true` when the engine started and answered the UCI handshake.
 * @property message What went wrong, in words for the user; `null` when [available].
 */
data class DesktopEngineStatus(
    val available: Boolean,
    val message: String?,
)

/**
 * The answer of `GET /api/desktop/status`.
 *
 * @property ready Always `true` in a `200` response; the endpoint answers `503` until start-up has finished.
 * @property version The application version, or `dev` when not running from a packaged jar.
 * @property engine The result of the engine check made at start-up.
 */
data class DesktopStatus(
    val ready: Boolean,
    val version: String,
    val engine: DesktopEngineStatus,
)

/**
 * Tells the desktop shell and the interface when the application can be used and whether analysis will work.
 * Like every `/api` path under the desktop profile it requires the launch secret.
 */
@RestController
@RequestMapping("/api/desktop")
@Profile(DesktopEnvironmentPostProcessor.PROFILE)
class DesktopStatusController(
    private val startup: DesktopStartup,
) {
    /** `200` with the status once start-up has finished; `503` with `ready=false` before that. */
    @GetMapping("/status")
    fun status(): ResponseEntity<DesktopStatus> {
        val engine = startup.engine
        val version = ChessProbeApplication::class.java.`package`?.implementationVersion ?: "dev"
        return if (engine == null) {
            ResponseEntity
                .status(HttpStatus.SERVICE_UNAVAILABLE)
                .body(DesktopStatus(false, version, DesktopEngineStatus(false, "ChessProbe is still starting.")))
        } else {
            ResponseEntity.ok(DesktopStatus(true, version, engine))
        }
    }
}

/**
 * What the desktop build does once, when start-up finishes.
 *
 * 1. Work a previous run left unfinished is released. Only one process can use a data directory, so a job
 *    marked as running at start-up belongs to a process that is gone; its lease is ended so the normal
 *    recovery sweep picks it up within seconds instead of after the 30-minute lease.
 * 2. The engine is checked, so a missing or broken engine is reported before the user starts an analysis.
 */
@Component
@Profile(DesktopEnvironmentPostProcessor.PROFILE)
class DesktopStartup(
    private val jdbcTemplate: JdbcTemplate,
    private val stockfishProperties: StockfishProperties,
) {
    private val log = LoggerFactory.getLogger(DesktopStartup::class.java)

    @Volatile
    private var engineStatus: DesktopEngineStatus? = null

    /** The engine check's result; `null` until start-up has finished. */
    val engine: DesktopEngineStatus? get() = engineStatus

    /** Runs the two steps described on the class. */
    @EventListener(ApplicationReadyEvent::class)
    fun onReady() {
        val expired = Timestamp.from(Instant.now().minusSeconds(1))
        val jobs = jdbcTemplate.update("UPDATE async_job SET lease_expires_at = ? WHERE status = 'PROCESSING'", expired)
        val archives =
            jdbcTemplate.update("UPDATE archive_derived_processing SET lease_expires_at = ? WHERE status = 'PROCESSING'", expired)
        if (jobs + archives > 0) log.info("Released {} import job(s) and {} archive step(s) left by a previous run", jobs, archives)

        val status = if (stockfishProperties.requireMock) ENGINE_DISABLED else DesktopEngineProbe.probe(stockfishProperties.path)
        if (!status.available) log.warn("Chess engine unavailable: {}", status.message)
        engineStatus = status
        DesktopEnvironmentPostProcessor.started = true
        // The shell waits for this line on the pipe it owns before it sends the launch secret anywhere: a
        // line on that pipe can only come from the process it started, unlike an answer on a TCP port.
        println(READY_LINE)
    }

    /** The line that tells the desktop shell start-up has finished. */
    companion object {
        /** Printed alone on standard output once the application can serve requests. */
        const val READY_LINE = "CHESSPROBE_READY"

        private val ENGINE_DISABLED = DesktopEngineStatus(false, "The chess engine is switched off in this configuration.")
    }
}

/** Starts the engine once and waits for it to answer the UCI handshake. */
object DesktopEngineProbe {
    private val DEFAULT_TIMEOUT: Duration = Duration.ofSeconds(10)

    /**
     * Resolves [command] the way analysis does, starts it, sends `uci` and waits up to [timeout] for `uciok`.
     * The process is always stopped before returning. Never throws: every failure becomes a status whose
     * message can be shown to the user.
     */
    fun probe(
        command: String,
        timeout: Duration = DEFAULT_TIMEOUT,
    ): DesktopEngineStatus {
        val executable =
            StockfishExecutableResolver.resolveExecutableFile(command)
                ?: return DesktopEngineStatus(false, "The engine file is missing. Install ChessProbe again.")
        val process =
            try {
                ProcessBuilder(executable.path).redirectErrorStream(true).start()
            } catch (failure: IOException) {
                return DesktopEngineStatus(false, "The engine could not be started on this computer (${failure.message}).")
            }
        return try {
            process.outputStream.write("uci\n".toByteArray())
            process.outputStream.flush()
            val answered =
                CompletableFuture
                    .supplyAsync {
                        process.inputStream
                            .bufferedReader()
                            .lineSequence()
                            .any { it.trim() == "uciok" }
                    }.get(timeout.toMillis(), TimeUnit.MILLISECONDS)
            if (answered) DesktopEngineStatus(true, null) else DesktopEngineStatus(false, "The engine stopped without answering.")
        } catch (expected: TimeoutException) {
            DesktopEngineStatus(false, "The engine did not answer in time.")
        } catch (failure: IOException) {
            DesktopEngineStatus(false, "The engine stopped unexpectedly (${failure.message}).")
        } catch (failure: ExecutionException) {
            DesktopEngineStatus(false, "The engine stopped unexpectedly (${failure.cause?.message}).")
        } finally {
            process.destroyForcibly()
        }
    }
}
