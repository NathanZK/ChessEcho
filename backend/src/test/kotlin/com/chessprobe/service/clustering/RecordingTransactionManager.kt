package com.chessprobe.service.clustering

import org.springframework.transaction.PlatformTransactionManager
import org.springframework.transaction.TransactionDefinition
import org.springframework.transaction.TransactionStatus
import org.springframework.transaction.support.SimpleTransactionStatus

/**
 * Tracks transactions per thread so tests can assert transaction boundaries. Honours propagation:
 * PROPAGATION_REQUIRED joins an active transaction, every other behaviour opens a new (nested) one.
 */
internal class RecordingTransactionManager : PlatformTransactionManager {
    private val depth = ThreadLocal.withInitial { 0 }

    @Volatile
    var commitCount = 0
        private set

    fun isActive(): Boolean = depth.get() > 0

    /** Number of physical transactions currently open on this thread. */
    fun depth(): Int = depth.get()

    override fun getTransaction(definition: TransactionDefinition?): TransactionStatus {
        val propagation = definition?.propagationBehavior ?: TransactionDefinition.PROPAGATION_REQUIRED
        if (propagation == TransactionDefinition.PROPAGATION_REQUIRED && isActive()) {
            return SimpleTransactionStatus(false)
        }
        depth.set(depth.get() + 1)
        return SimpleTransactionStatus(true)
    }

    override fun commit(status: TransactionStatus) {
        if (!status.isNewTransaction) return
        depth.set(depth.get() - 1)
        commitCount++
    }

    override fun rollback(status: TransactionStatus) {
        if (!status.isNewTransaction) return
        depth.set(depth.get() - 1)
    }
}
