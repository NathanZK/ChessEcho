package com.chessprobe.desktop

import org.junit.jupiter.api.Test
import org.junit.jupiter.api.assertThrows
import org.junit.jupiter.api.io.TempDir
import java.io.ByteArrayInputStream
import java.nio.channels.FileChannel
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.Paths
import java.nio.file.StandardOpenOption
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.test.assertContains
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/** The small pieces of the desktop runtime that need no Spring context. */
class DesktopSupportTest {
    @TempDir
    lateinit var temp: Path

    @Test
    fun `the data directory follows each operating system's convention`() {
        assertEquals(
            Paths.get("/Volumes/home/ada", "Library", "Application Support", "ChessProbe"),
            DesktopPaths.defaultDataDirectory("Mac OS X", { null }, "/Volumes/home/ada"),
        )
        assertEquals(
            Paths.get("C:\\Users\\Ada\\AppData\\Local", "ChessProbe"),
            DesktopPaths.defaultDataDirectory("Windows 11", {
                if (it ==
                    "LOCALAPPDATA"
                ) {
                    "C:\\Users\\Ada\\AppData\\Local"
                } else {
                    null
                }
            }, "C:\\Users\\Ada"),
        )
        assertEquals(
            Paths.get("/home/ada", ".local", "share", "ChessProbe"),
            DesktopPaths.defaultDataDirectory("Linux", { null }, "/home/ada"),
        )
        assertEquals(
            Paths.get("/data/xdg", "ChessProbe"),
            DesktopPaths.defaultDataDirectory("Linux", { if (it == "XDG_DATA_HOME") "/data/xdg" else null }, "/home/ada"),
        )
    }

    @Test
    fun `the data directory is private to its owner, even if created earlier, and may contain spaces and non-ascii characters`() {
        fun permissions(path: Path) =
            java.nio.file.attribute.PosixFilePermissions
                .toString(Files.getPosixFilePermissions(path))
        val directory = DesktopPaths.createPrivateDirectory(temp.resolve("Zoë Müller").resolve("Chess Probe"))
        assertTrue(Files.isDirectory(directory))
        if (!directory.fileSystem.supportedFileAttributeViews().contains("posix")) return
        assertEquals("rwx------", permissions(directory))

        // The shell creates the directory first, with default permissions; the backend tightens it.
        val shared = Files.createDirectories(temp.resolve("created by the shell"))
        Files.setPosixFilePermissions(
            shared,
            java.nio.file.attribute.PosixFilePermissions
                .fromString("rwxr-xr-x"),
        )
        DesktopPaths.createPrivateDirectory(shared)
        assertEquals("rwx------", permissions(shared))
    }

    @Test
    fun `a directory locked by another holder is reported as already running and locking twice is harmless`() {
        val mine = Files.createDirectories(temp.resolve("mine"))
        DesktopEnvironmentPostProcessor.lockDataDirectory(mine)
        DesktopEnvironmentPostProcessor.lockDataDirectory(mine)

        val taken = Files.createDirectories(temp.resolve("taken"))
        FileChannel.open(taken.resolve("chessprobe.lock"), StandardOpenOption.CREATE, StandardOpenOption.WRITE).use { channel ->
            channel.lock().use {
                val failure = assertThrows<DesktopFatalException> { DesktopEnvironmentPostProcessor.lockDataDirectory(taken) }
                assertContains(failure.message.orEmpty(), "already running")
            }
        }
    }

    @Test
    fun `the process exits when its launcher's pipe closes, as a failure if start-up had not finished`() {
        fun exitCodeAfterEndOfInput(): Int {
            val exited = CountDownLatch(1)
            var code = -1
            DesktopEnvironmentPostProcessor.watchStandardInput(
                ByteArrayInputStream(ByteArray(0)),
                exit = {
                    code = it
                    exited.countDown()
                },
                halt = {},
            )
            assertTrue(exited.await(5, TimeUnit.SECONDS), "end of input must stop the process")
            return code
        }
        val before = DesktopEnvironmentPostProcessor.started
        try {
            DesktopEnvironmentPostProcessor.started = false
            assertEquals(1, exitCodeAfterEndOfInput(), "no launcher during start-up is an error, not a silent exit")
            DesktopEnvironmentPostProcessor.started = true
            assertEquals(0, exitCodeAfterEndOfInput(), "the launcher quitting later is a normal exit")
        } finally {
            DesktopEnvironmentPostProcessor.started = before
        }
    }

    @Test
    fun `a start-up failure is put in words the user can act on`() {
        val known = IllegalStateException("context failed", DesktopFatalException("ChessProbe is already running."))
        assertEquals("ChessProbe is already running.", DesktopFailureReporter.describe(known))
        val unknown = IllegalStateException("context failed", java.net.BindException("Address already in use"))
        assertEquals("ChessProbe could not start. Address already in use", DesktopFailureReporter.describe(unknown))
    }

    @Test
    fun `a uuid cast of a parameter is removed for sqlite and nothing else is touched`() {
        assertEquals("VALUES (?, ?, CAST(? AS BIGINT))", SqliteSql.adapt("VALUES (CAST(? AS UUID), cast( ?  as uuid ), CAST(? AS BIGINT))"))
        assertEquals("SELECT ?1 FROM t", SqliteSql.adapt("SELECT CAST(?1 AS uuid) FROM t"))
        val untouched = "SELECT uuid_column FROM t WHERE id = ?"
        assertEquals(untouched, SqliteSql.adapt(untouched))
    }

    @Test
    fun `a uuid cast sqlite would turn into a number is refused instead of run`() {
        for (sql in listOf(
            "SELECT CAST(COALESCE(?, ?) AS uuid)",
            "SELECT CAST(id AS UUID) FROM t",
            "SELECT ?::uuid",
            "SELECT CAST('a' AS uuid)",
        )) {
            assertThrows<IllegalArgumentException>(sql) { SqliteSql.adapt(sql) }
        }
    }

    @Test
    fun `the engine check reports a missing engine and a program that is not an engine`() {
        val missing = DesktopEngineProbe.probe(temp.resolve("no-engine-here").toString())
        assertEquals(false, missing.available)
        assertContains(missing.message.orEmpty(), "missing")

        val notAnEngine = temp.resolve("silent")
        Files.writeString(notAnEngine, "#!/bin/sh\nexit 0\n")
        notAnEngine.toFile().setExecutable(true)
        if (!System.getProperty("os.name").lowercase().contains("win")) {
            val silent = DesktopEngineProbe.probe(notAnEngine.toString(), java.time.Duration.ofSeconds(5))
            assertEquals(false, silent.available)
        }
    }
}
