package com.chessprobe.desktop

import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.Paths
import java.nio.file.attribute.PosixFilePermissions

/** Where the desktop build keeps a user's data, and how that directory is laid out. */
object DesktopPaths {
    /** Name of the database file inside the data directory. */
    const val DATABASE_FILE = "chessprobe.db"

    /**
     * The per-user data directory the operating system expects: `~/Library/Application Support/ChessProbe` on
     * macOS, `%LOCALAPPDATA%\ChessProbe` on Windows (the local profile: a roaming or redirected
     * profile is not a safe place for a database file), and `$XDG_DATA_HOME/ChessProbe` (default `~/.local/share`)
     * elsewhere. [osName], [env] and [userHome] are parameters so the rule can be tested on any machine.
     */
    fun defaultDataDirectory(
        osName: String = System.getProperty("os.name"),
        env: (String) -> String? = System::getenv,
        userHome: String = System.getProperty("user.home"),
    ): Path {
        val os = osName.lowercase()
        return when {
            os.contains("mac") -> Paths.get(userHome, "Library", "Application Support", APP_DIRECTORY)
            os.contains("win") ->
                Paths.get(
                    env("LOCALAPPDATA")?.takeIf { it.isNotBlank() } ?: Paths.get(userHome, "AppData", "Local").toString(),
                    APP_DIRECTORY,
                )
            else ->
                Paths.get(
                    env("XDG_DATA_HOME")?.takeIf { it.isNotBlank() } ?: Paths.get(userHome, ".local", "share").toString(),
                    APP_DIRECTORY,
                )
        }
    }

    /**
     * Creates [directory] and any missing parents and, where the file system has POSIX permissions, makes it
     * readable by its owner only. An existing directory is tightened too: the desktop shell creates the data
     * directory before the backend starts, with the operating system's default permissions, and on a shared
     * Linux machine those would let other users read the database.
     */
    fun createPrivateDirectory(directory: Path): Path {
        Files.createDirectories(directory)
        if (directory.fileSystem.supportedFileAttributeViews().contains("posix")) {
            Files.setPosixFilePermissions(directory, PosixFilePermissions.fromString("rwx------"))
        }
        return directory
    }

    private const val APP_DIRECTORY = "ChessProbe"
}
