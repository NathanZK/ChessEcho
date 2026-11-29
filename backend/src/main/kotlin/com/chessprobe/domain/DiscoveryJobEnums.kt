package com.chessprobe.domain

/** Lifecycle of a recurring-weakness discovery job; `COMPLETED`, `FAILED` and `CANCELLED` are terminal. */
enum class DiscoveryJobStatus {
    QUEUED,
    PROCESSING,
    COMPLETED,
    FAILED,
    CANCELLED,
    ;

    /** `true` for `COMPLETED`, `FAILED` and `CANCELLED`, after which the job never changes status. */
    fun isTerminal(): Boolean = this in TERMINAL_STATUSES

    /**
     * Whether moving to [target] is allowed: `QUEUED` may go to `PROCESSING` or `CANCELLED`, `PROCESSING` may go to any
     * terminal status, and terminal statuses never change.
     */
    fun canTransitionTo(target: DiscoveryJobStatus): Boolean =
        when (this) {
            QUEUED -> target in setOf(PROCESSING, CANCELLED)
            PROCESSING -> target in setOf(COMPLETED, FAILED, CANCELLED)
            COMPLETED, FAILED, CANCELLED -> false
        }

    /** Holds the terminal-status set behind [isTerminal]. */
    companion object {
        private val TERMINAL_STATUSES = setOf(COMPLETED, FAILED, CANCELLED)
    }
}

/**
 * Pipeline stage reported as progress for a recurring-weakness discovery job, in execution order; `FAILED` and
 * `CANCELLED` mirror the terminal job status.
 */
enum class DiscoveryStage {
    INITIALIZING,
    INGESTION,
    EVALUATION,
    CLUSTERING,
    PROFILING,
    COMPLETE,
    FAILED,
    CANCELLED,
}
