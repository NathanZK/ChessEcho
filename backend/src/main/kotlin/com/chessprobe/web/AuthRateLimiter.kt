package com.chessprobe.web

import com.chessprobe.config.SessionCookieProperties
import com.chessprobe.service.auth.CanonicalEmail
import com.chessprobe.service.auth.TooManyAuthAttemptsException
import org.springframework.stereotype.Component
import java.time.Clock
import java.time.Instant
import java.util.concurrent.ConcurrentHashMap

/**
 * Fixed-window, in-memory throttle for login and registration (#862). Each attempt counts against its client
 * address and then its canonical email before any password hashing runs, so a concurrent burst cannot slip past
 * the threshold. [refund] gives a successful login back to the email count only; the client count keeps every
 * attempt, so successes cannot be interleaved to reset it.
 *
 * shortcut: counters live in this process only; move them to shared storage if ChessProbe runs more than one instance.
 */
@Component
class AuthRateLimiter(
    properties: SessionCookieProperties,
    private val clock: Clock = Clock.systemUTC(),
) {
    private val limits = properties.rateLimit
    private val windows = ConcurrentHashMap<String, Window>()

    internal val trackedKeyCount: Int get() = windows.size

    /** Counts one attempt; throws [TooManyAuthAttemptsException] once the email or client exceeds its limit. */
    fun acquire(
        action: String,
        email: String,
        client: String,
    ) {
        val now = clock.instant()
        val clientKey = clientKey(action, client)
        val emailKey = emailKey(action, email)
        if (windows.size >= MAX_TRACKED_KEYS) {
            windows.values.removeIf { it.expiredAt(now) }
            // Fail closed instead of growing without bound under a flood of distinct keys.
            if (windows.size >= MAX_TRACKED_KEYS && !(windows.containsKey(clientKey) && windows.containsKey(emailKey))) {
                throw TooManyAuthAttemptsException()
            }
        }
        // Client first: a locked-out client is refused before its (possibly fresh) email adds a key.
        if (increment(clientKey, now) > limits.maxAttemptsPerClient) throw TooManyAuthAttemptsException()
        if (increment(emailKey, now) > limits.maxAttemptsPerEmail) throw TooManyAuthAttemptsException()
    }

    /** Takes a successful login back from the email count; the client count is never refunded. */
    fun refund(
        action: String,
        email: String,
    ) {
        windows.computeIfPresent(emailKey(action, email)) { _, window -> window.copy(count = window.count - 1) }
    }

    private fun increment(
        key: String,
        now: Instant,
    ): Int =
        checkNotNull(
            windows.compute(key) { _, window ->
                if (window == null || window.expiredAt(now)) Window(now.plus(limits.window), 1) else window.copy(count = window.count + 1)
            },
        ).count

    private fun emailKey(
        action: String,
        email: String,
    ) = "$action:email:${CanonicalEmail.normalize(email)}"

    // shortcut: keyed on the socket address, so behind a reverse proxy every user shares one bucket;
    // trust a vetted forwarded-for header here if ChessProbe is ever deployed behind one.
    private fun clientKey(
        action: String,
        client: String,
    ) = "$action:client:$client"

    private data class Window(
        val endsAt: Instant,
        val count: Int,
    ) {
        fun expiredAt(now: Instant) = !now.isBefore(endsAt)
    }

    internal companion object {
        const val MAX_TRACKED_KEYS = 10_000
    }
}
