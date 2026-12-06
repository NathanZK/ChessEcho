package com.chessprobe.desktop

import org.springframework.boot.SpringApplication
import org.springframework.boot.env.EnvironmentPostProcessor
import org.springframework.core.Ordered
import org.springframework.core.env.ConfigurableEnvironment
import org.springframework.core.env.MapPropertySource
import java.io.InputStream
import java.nio.channels.FileChannel
import java.nio.channels.FileLock
import java.nio.channels.OverlappingFileLockException
import java.nio.file.Path
import java.nio.file.Paths
import java.nio.file.StandardOpenOption
import java.util.concurrent.ConcurrentHashMap
import kotlin.concurrent.thread
import kotlin.system.exitProcess

/**
 * Prepares the environment for the `desktop` profile before anything else starts; under any other profile it
 * does nothing. In order it:
 *
 * 1. resolves the data directory (`chessprobe.desktop.data-dir`, else [DesktopPaths.defaultDataDirectory]) and
 *    creates it with `logs` and `backups` inside;
 * 2. takes an exclusive lock on `chessprobe.lock` there and keeps it until the process exits. A second process
 *    on the same directory fails with a [DesktopFatalException] and never opens the database: the in-memory
 *    analysis queue and job locks assume one process;
 * 3. points the application at the SQLite file and the log file in that directory;
 * 4. when `chessprobe.desktop.watch-stdin=true`, exits the process when standard input reaches end of file.
 *    The desktop shell holds the other end of that pipe, so this happens when the shell quits, crashes or is
 *    killed, and no backend is left running without a window. If that happens before start-up has finished
 *    the exit is reported as a failure.
 */
class DesktopEnvironmentPostProcessor :
    EnvironmentPostProcessor,
    Ordered {
    override fun postProcessEnvironment(
        environment: ConfigurableEnvironment,
        application: SpringApplication,
    ) {
        if (PROFILE !in environment.activeProfiles) return
        desktopActive = true
        if (environment.getProperty("chessprobe.desktop.watch-stdin", Boolean::class.java, false)) {
            watchStandardInput(System.`in`)
        }
        val configured = environment.getProperty(DATA_DIR_PROPERTY)?.takeIf { it.isNotBlank() }
        val dataDirectory = (configured?.let { Paths.get(it) } ?: DesktopPaths.defaultDataDirectory()).toAbsolutePath().normalize()
        DesktopPaths.createPrivateDirectory(dataDirectory)
        val logs = DesktopPaths.createPrivateDirectory(dataDirectory.resolve("logs"))
        DesktopPaths.createPrivateDirectory(dataDirectory.resolve(BACKUP_DIRECTORY))
        lockDataDirectory(dataDirectory)

        val properties =
            SqliteSettings.springProperties(dataDirectory.resolve(DesktopPaths.DATABASE_FILE)) +
                mapOf(
                    DATA_DIR_PROPERTY to dataDirectory.toString(),
                    "logging.file.name" to logs.resolve("chessprobe.log").toString(),
                )
        environment.propertySources.addFirst(MapPropertySource("chessprobeDesktop", properties))
    }

    // After profiles and config files are loaded, before DatasourcePasswordStartupGuard.
    override fun getOrder(): Int = Ordered.LOWEST_PRECEDENCE - ORDER_BEFORE_GUARDS

    /** Profile and property names, and the process-wide state the desktop profile keeps. */
    companion object {
        /** The Spring profile that turns the desktop behaviour on. */
        const val PROFILE = "desktop"

        /** Property (environment variable `CHESSPROBE_DESKTOP_DATA_DIR`) naming the data directory. */
        const val DATA_DIR_PROPERTY = "chessprobe.desktop.data-dir"

        /** Directory inside the data directory that holds pre-migration database backups. */
        const val BACKUP_DIRECTORY = "backups"

        private const val LOCK_FILE = "chessprobe.lock"
        private const val ORDER_BEFORE_GUARDS = 10
        private const val SHUTDOWN_GRACE_MS = 8_000L

        /** True once the desktop profile has been seen in this process. */
        @Volatile
        var desktopActive: Boolean = false
            private set

        /** Set once start-up has finished; before that, losing the launcher is reported as a failure. */
        @Volatile
        var started: Boolean = false

        // Held for the life of the process; the operating system releases a lock when its process ends,
        // however it ends, so a crash never leaves the directory locked.
        private val heldLocks = ConcurrentHashMap<Path, FileLock>()

        /**
         * Takes the exclusive lock on [dataDirectory] for this process. A second call for the same directory
         * in the same process is a no-op.
         *
         * @throws DesktopFatalException if another process holds it.
         */
        fun lockDataDirectory(dataDirectory: Path) {
            if (heldLocks.containsKey(dataDirectory)) return
            val channel = FileChannel.open(dataDirectory.resolve(LOCK_FILE), StandardOpenOption.CREATE, StandardOpenOption.WRITE)
            val lock =
                try {
                    channel.tryLock()
                } catch (expected: OverlappingFileLockException) {
                    null
                }
            if (lock == null) {
                channel.close()
                throw DesktopFatalException(
                    "ChessProbe is already running. Close the other ChessProbe window, or wait a few seconds " +
                        "if you have just closed it, and try again.",
                )
            }
            heldLocks[dataDirectory] = lock
        }

        /**
         * Starts a daemon thread that reads [input] to its end and then stops the process: a normal exit first,
         * which runs Spring's shutdown, and a hard halt if that has not finished after eight seconds.
         */
        fun watchStandardInput(
            input: InputStream,
            exit: (Int) -> Unit = { exitProcess(it) },
            halt: (Int) -> Unit = { Runtime.getRuntime().halt(it) },
        ) {
            thread(isDaemon = true, name = "desktop-parent-watch") {
                val buffer = ByteArray(STDIN_BUFFER_SIZE)
                try {
                    while (input.read(buffer) >= 0) {
                        // The shell never writes; anything read is ignored.
                    }
                } catch (expected: java.io.IOException) {
                    // A broken pipe means the same as end of file: the launcher is gone.
                }
                thread(isDaemon = true, name = "desktop-halt-timer") {
                    Thread.sleep(SHUTDOWN_GRACE_MS)
                    halt(1)
                }
                if (started) {
                    exit(0)
                } else {
                    // Standard input was never a live pipe (run from a terminal with input redirected, or by
                    // a service manager), or the launcher died at once: say so instead of vanishing.
                    System.err.println(
                        DesktopFailureReporter.FATAL_PREFIX +
                            "ChessProbe stopped because the program that started it is no longer running.",
                    )
                    exit(1)
                }
            }
        }

        private const val STDIN_BUFFER_SIZE = 256
    }
}
