package com.chessprobe.service.clustering

import com.chessprobe.config.PositionClusteringProperties
import com.chessprobe.repository.PositionRepository
import com.chessprobe.repository.clustering.PositionContinuationArtifactRepository
import com.chessprobe.service.StockfishService
import com.chessprobe.service.similarity.SimilarityConcurrencyManager
import org.mockito.kotlin.any
import org.mockito.kotlin.doReturn
import org.mockito.kotlin.mock
import org.springframework.transaction.support.TransactionTemplate

/**
 * A [DynamicContinuationCoordinator] over mocked repositories (the recovery sweep finds nothing unless
 * [positionRepository] says otherwise) and a fixed engine digest, so only the engine, allowance, queue size and permit
 * gate of the test vary. The caller must `destroy()` it.
 */
internal fun testCoordinator(
    stockfishService: StockfishService,
    positionRepository: PositionRepository =
        mock { on { findEligiblePositionsForContinuation(any(), any(), any(), any()) } doReturn emptyList() },
    precomputeTimeoutMs: Long = DynamicContinuationCoordinator.DEFAULT_PRECOMPUTE_TIMEOUT_MS,
    queueCapacity: Int = 10000,
    concurrencyManager: SimilarityConcurrencyManager? = null,
): DynamicContinuationCoordinator =
    DynamicContinuationCoordinator(
        artifactRepository = mock<PositionContinuationArtifactRepository>(),
        positionRepository = positionRepository,
        stockfishService = stockfishService,
        properties = PositionClusteringProperties(),
        transactionTemplate = TransactionTemplate(RecordingTransactionManager()),
        queueCapacity = queueCapacity,
        precomputeTimeoutMs = precomputeTimeoutMs,
        concurrencyManager = concurrencyManager,
        engineDigestProvider = { "digest" },
    )
