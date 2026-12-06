package com.chessprobe.desktop

import org.springframework.boot.context.event.ApplicationFailedEvent
import org.springframework.context.ApplicationListener

/**
 * A start-up failure the user can act on. Its [message] is shown as-is by the desktop shell, so it is written
 * for the person using the application, not for a log.
 */
class DesktopFatalException(
    message: String,
    cause: Throwable? = null,
) : RuntimeException(message, cause)

/**
 * Tells the desktop shell why start-up failed. When the application fails to start under the `desktop`
 * profile it prints one line to standard error, `CHESSPROBE_FATAL: <message>`: the message of a
 * [DesktopFatalException] if one is in the cause chain, otherwise a generic sentence with the root cause. The
 * full stack trace still goes to the log. Outside the desktop profile it does nothing.
 */
class DesktopFailureReporter : ApplicationListener<ApplicationFailedEvent> {
    override fun onApplicationEvent(event: ApplicationFailedEvent) {
        if (!DesktopEnvironmentPostProcessor.desktopActive) return
        System.err.println(FATAL_PREFIX + describe(event.exception))
        System.err.flush()
    }

    /** The marker the shell looks for, and the wording of failures. */
    companion object {
        /** Prefix of the single line the desktop shell reads from standard error. */
        const val FATAL_PREFIX = "CHESSPROBE_FATAL: "

        /** The user-facing sentence for [failure]; see the class description. */
        fun describe(failure: Throwable): String {
            var cause: Throwable? = failure
            var root: Throwable = failure
            while (cause != null) {
                if (cause is DesktopFatalException) return cause.message.orEmpty()
                root = cause
                cause = cause.cause.takeIf { it !== cause }
            }
            val detail = (root.message ?: root.javaClass.simpleName).lineSequence().first().take(MAX_DETAIL_LENGTH)
            return "ChessProbe could not start. $detail"
        }

        private const val MAX_DETAIL_LENGTH = 300
    }
}
