package com.chessprobe.service

import java.io.File
import java.security.MessageDigest

/**
 * Locates the Stockfish binary and derives the engine identity digest that keys cached continuation results.
 *
 * Stateless; reads the file system and `PATH` but never starts the engine.
 */
object StockfishExecutableResolver {
    /**
     * Resolves [command] to a canonical executable file: used as a path when absolute or containing a separator,
     * otherwise looked up on `PATH` in order. Returns `null` when nothing executable is found.
     */
    fun resolveExecutableFile(command: String): File? {
        val file = File(command)
        if (file.isAbsolute || command.contains(File.separator)) {
            return if (file.isFile && file.canExecute()) file.canonicalFile else null
        }
        val pathEnv = System.getenv("PATH") ?: return null
        for (dir in pathEnv.split(File.pathSeparator)) {
            if (dir.isBlank()) continue
            val candidate = File(dir, command)
            if (candidate.isFile && candidate.canExecute()) {
                return candidate.canonicalFile
            }
        }
        return null
    }

    /**
     * Lowercase hex SHA-256 of [file]'s bytes, streamed.
     *
     * @throws java.io.IOException when the file cannot be read.
     */
    fun computeFileSha256(file: File): String {
        val digest = MessageDigest.getInstance("SHA-256")
        file.inputStream().use { input ->
            val buffer = ByteArray(8192)
            var bytesRead: Int
            while (input.read(buffer).also { bytesRead = it } != -1) {
                digest.update(buffer, 0, bytesRead)
            }
        }
        return digest.digest().joinToString("") { "%02x".format(it) }
    }

    /**
     * Stable lowercase hex SHA-256 of `"unresolved:" + command`, used as the engine identity when the binary
     * cannot be located.
     */
    fun computeFallbackDigest(command: String): String {
        val digest = MessageDigest.getInstance("SHA-256").digest("unresolved:$command".toByteArray())
        return digest.joinToString("") { "%02x".format(it) }
    }
}
