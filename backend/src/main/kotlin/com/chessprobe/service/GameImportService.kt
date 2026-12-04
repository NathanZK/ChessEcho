package com.chessprobe.service

import com.chessprobe.domain.AsyncJob
import com.chessprobe.domain.ChessAccount
import com.chessprobe.domain.ImportFailureReason
import com.chessprobe.domain.ImportedArchive
import com.chessprobe.domain.Platform
import com.chessprobe.domain.PlayerColor
import com.chessprobe.domain.TimeControl
import com.chessprobe.dto.ImportGamesRequest
import com.chessprobe.repository.AppUserRepository
import com.chessprobe.repository.ArchiveDerivedProcessingRepository
import com.chessprobe.repository.AsyncJobRepository
import com.chessprobe.repository.ChessAccountRepository
import com.chessprobe.repository.EngineAnalysisRepository
import com.chessprobe.repository.GameRepository
import com.chessprobe.repository.ImportedArchiveRepository
import com.chessprobe.repository.PositionOccurrenceRepository
import com.chessprobe.repository.PositionRepository
import com.chessprobe.repository.PuzzleSchedulingEventRepository
import com.chessprobe.repository.UserPositionStatsRepository
import com.chessprobe.repository.UserPositionWeaknessRepository
import com.chessprobe.service.auth.AuthenticatedPrincipal
import com.chessprobe.service.similarity.SimilarityPreparationService
import org.slf4j.LoggerFactory
import org.springframework.beans.factory.annotation.Autowired
import org.springframework.beans.factory.annotation.Value
import org.springframework.context.annotation.Lazy
import org.springframework.scheduling.annotation.Async
import org.springframework.scheduling.annotation.Scheduled
import org.springframework.stereotype.Service
import org.springframework.transaction.support.TransactionTemplate
import java.time.Duration
import java.time.Instant
import java.time.YearMonth
import java.time.ZoneOffset
import java.util.UUID
import javax.sql.DataSource

/**
 * Creates, runs and recovers Chess.com game-import jobs ([AsyncJob]): fetches monthly archives,
 * stores games and runs the derived position stages, without ever starting engine analysis.
 *
 * Job execution is guarded by a 30-minute worker lease so a crashed worker's job can be reclaimed.
 * Optional collaborators default to locally constructed instances when not injected (test seams).
 */
@Service
class GameImportService(
    private val asyncJobRepository: AsyncJobRepository,
    private val appUserRepository: AppUserRepository,
    private val chessAccountRepository: ChessAccountRepository,
    private val gameRepository: GameRepository,
    private val importedArchiveRepository: ImportedArchiveRepository,
    private val archiveDerivedProcessingRepository: ArchiveDerivedProcessingRepository,
    private val chessComClient: ChessComClient,
    private val gameParserService: GameParserService,
    private val userPositionStatsRepository: UserPositionStatsRepository,
    private val positionOccurrenceRepository: PositionOccurrenceRepository,
    private val positionRepository: PositionRepository,
    private val transactionTemplate: TransactionTemplate,
    private val accountOwnershipService: AccountOwnershipService,
    private val engineAnalysisRepository: EngineAnalysisRepository,
    private val userPositionWeaknessRepository: UserPositionWeaknessRepository,
    private val puzzleSchedulingEventRepository: PuzzleSchedulingEventRepository,
    private val dataSource: DataSource,
    @Value("\${chessprobe.import.derived-game-batch-size:1000}")
    private val derivedGameBatchSize: Int = DerivedProcessingCoordinator.DEFAULT_DERIVED_GAME_BATCH_SIZE,
    @Value("\${chessprobe.import.stale-queued-job-threshold-ms:$DEFAULT_STALE_QUEUED_JOB_THRESHOLD_MS}")
    private val staleQueuedJobThresholdMs: Long = DEFAULT_STALE_QUEUED_JOB_THRESHOLD_MS,
    userPositionStatsBatchService: UserPositionStatsBatchService? = null,
    puzzleSchedulingEventDispatcher: PuzzleSchedulingEventDispatcher? = null,
    derivedProcessingCoordinator: DerivedProcessingCoordinator? = null,
    monthImportCoordinator: MonthImportCoordinator? = null,
    private val similarityPreparationService: SimilarityPreparationService? = null,
) {
    private val log = LoggerFactory.getLogger(javaClass)

    // Spring proxy of this service, so recovery goes through @Async instead of running on the scheduler thread.
    @Autowired
    @Lazy
    private lateinit var self: GameImportService

    private val userPositionStatsBatchService =
        userPositionStatsBatchService ?: UserPositionStatsBatchService(
            positionOccurrenceRepository = positionOccurrenceRepository,
            userPositionStatsRepository = userPositionStatsRepository,
            positionRepository = positionRepository,
            transactionTemplate = transactionTemplate,
        )

    private val puzzleSchedulingEventDispatcher =
        puzzleSchedulingEventDispatcher ?: PuzzleSchedulingEventDispatcher(
            positionOccurrenceRepository = positionOccurrenceRepository,
            userPositionWeaknessRepository = userPositionWeaknessRepository,
            engineAnalysisRepository = engineAnalysisRepository,
            puzzleSchedulingEventRepository = puzzleSchedulingEventRepository,
        )

    private val derivedProcessingCoordinator =
        derivedProcessingCoordinator ?: DerivedProcessingCoordinator(
            archiveDerivedProcessingRepository = archiveDerivedProcessingRepository,
            gameRepository = gameRepository,
            gameParserService = gameParserService,
            puzzleSchedulingEventDispatcher = this.puzzleSchedulingEventDispatcher,
            userPositionStatsBatchService = this.userPositionStatsBatchService,
            transactionTemplate = transactionTemplate,
            dataSource = dataSource,
            derivedGameBatchSize = derivedGameBatchSize,
        )

    private val monthImportCoordinator =
        monthImportCoordinator ?: MonthImportCoordinator(
            chessComClient = chessComClient,
            gameRepository = gameRepository,
            importedArchiveRepository = importedArchiveRepository,
            derivedProcessingCoordinator = this.derivedProcessingCoordinator,
            transactionTemplate = transactionTemplate,
            gameOutcomeNormalizer = GameOutcomeNormalizer(PgnHeaderTagReader()),
        )

    /**
     * Statuses that count as an account's active import job, the 30-minute lease stamped on a claimed job, and the
     * derived-processing batch-size default.
     */
    companion object {
        private val ACTIVE_STATUSES = listOf("QUEUED", "PROCESSING")
        private val ASYNC_JOB_LEASE = Duration.ofMinutes(30)
        internal const val DEFAULT_DERIVED_GAME_BATCH_SIZE = DerivedProcessingCoordinator.DEFAULT_DERIVED_GAME_BATCH_SIZE
        private const val DEFAULT_STALE_QUEUED_JOB_THRESHOLD_MS = 300000L
    }

    /**
     * Starts an import for [request] and returns the job; see [startImportJob]. Kept for callers that only need the job.
     */
    fun createImportJob(request: ImportGamesRequest): AsyncJob = startImportJob(request, null).job

    /** As [startImportJob] for [principal], returning only the job. */
    fun createImportJob(
        request: ImportGamesRequest,
        principal: AuthenticatedPrincipal?,
    ): AsyncJob = startImportJob(request, principal).job

    /**
     * Resolves and authorizes the import account via [AccountOwnershipService.resolveImportAccount]
     * (null [principal] means a guest import) and returns the account's import job; does not run it.
     *
     * A guest import of a name with no shared account yet first confirms the player with Chess.com, outside any
     * transaction ([PlayerNotFoundException], [ChessComUnavailableException]); nothing is created on failure.
     *
     * The rest runs in one transaction with the account row locked, so concurrent starts for one account get one job.
     * An existing PROCESSING job whose lease expired is marked FAILED ([ImportFailureReason.INTERRUPTED]) and replaced.
     * Any other active job (QUEUED, or PROCESSING with a live lease) is adopted: it is returned unchanged, with the
     * period, time controls and colour of whoever started it, and `adopted = true`. Otherwise a QUEUED job is persisted.
     * Ownership and validation failures propagate from the resolver.
     */
    fun startImportJob(
        request: ImportGamesRequest,
        principal: AuthenticatedPrincipal?,
    ): ImportJobStart {
        if (principal == null && !request.isAuthenticatedForm()) {
            accountOwnershipService.confirmPlayerExists(request.platform?.name, request.username)
        }
        return transactionTemplate.execute {
            val account = accountOwnershipService.resolveImportAccount(request, principal)
            val lockedAccount =
                chessAccountRepository.findByIdForUpdate(account.id)
                    ?: throw AccountNotFoundException("Import account not found: ${account.id}")
            val active = asyncJobRepository.findByChessAccountIdAndStatusIn(lockedAccount.id, ACTIVE_STATUSES)
            if (active != null) {
                if (active.status == "PROCESSING" && isAsyncJobLeaseStale(active, Instant.now())) {
                    active.status = "FAILED"
                    active.failureReason = ImportFailureReason.INTERRUPTED
                    active.workerToken = null
                    active.leaseExpiresAt = null
                    active.updatedAt = Instant.now()
                    asyncJobRepository.saveAndFlush(active)
                } else {
                    return@execute ImportJobStart(active, adopted = true)
                }
            }

            val job =
                AsyncJob(
                    chessAccount = lockedAccount,
                    appUser = principal?.let { appUserRepository.getReferenceById(it.appUserId) },
                    username = lockedAccount.username,
                    platform = lockedAccount.platform,
                    status = "QUEUED",
                    fromDate = request.normalizedFromDate(),
                    toDate = request.normalizedToDate(),
                    timeControlsCsv = request.canonicalTimeControls(),
                    playerColor = request.playerColor!!.name,
                    analysisMultiPv = request.multiPv,
                    maxEligibleGames = request.maxEligibleGames,
                    configurationState = AsyncJob.CONFIGURATION_READY,
                )
            try {
                ImportJobStart(asyncJobRepository.saveAndFlush(job), adopted = false)
            } catch (_: org.springframework.dao.DataIntegrityViolationException) {
                throw ActiveImportJobException("An active import job already exists for account '${lockedAccount.id}'")
            }
        }!!
    }

    /**
     * Asynchronously executes a game import job by ID.
     * Loads the AsyncJob, fetches archive index, filters out completed past archives,
     * fetches unimported past months + current month, parses positions and updates UserPositionStats.
     * Engine analysis is never started here; it is requested explicitly via [AccountAnalysisService].
     *
     * Transaction boundaries are explicitly managed via TransactionTemplate around database operations,
     * ensuring no database transaction remains open during external HTTP calls to Chess.com.
     */
    @Async
    fun executeImportJob(jobId: UUID) {
        val claim = claimForExecution(jobId) ?: return
        val job = claim.job
        val account = job.chessAccount!!
        val request = requestFromJob(job)
        log.info("Starting import job ${job.id} for account ${account.id}")

        try {
            importJobArchives(claim, job, account, request)
        } catch (ex: Exception) {
            log.error("Import job ${job.id} failed", ex)
            transactionTemplate.executeWithoutResult {
                val current = claimLockedJob(claim) ?: return@executeWithoutResult
                current.failureReason = importFailureReasonOf(ex)
                current.workerToken = null
                current.leaseExpiresAt = null
                updateJobStatus(current, "FAILED")
            }
        }
    }

    private fun importJobArchives(
        claim: AsyncJobClaim,
        job: AsyncJob,
        account: ChessAccount,
        request: ImportGamesRequest,
    ) {
        val archiveUrls = fetchArchiveUrls(account.username, job.fromDate, job.toDate)
        val alreadyImportedArchives = fetchImportedArchives(account)
        val currentYearMonth = YearMonth.now(ZoneOffset.UTC).toString()

        var imported = 0
        var skipped = 0
        var processed = 0
        var found = 0
        var eligibleSelected = job.eligibleGamesSelected
        val maxEligible = job.maxEligibleGames

        for (archiveUrl in archiveUrls) {
            if (maxEligible != null && eligibleSelected >= maxEligible) break

            val yearMonth = parseArchiveYearMonth(archiveUrl)
            val isPastMonth = yearMonth.isNotEmpty() && yearMonth < currentYearMonth
            val importedArchive = alreadyImportedArchives[archiveUrl]?.takeIf { isPastMonth }
            // null when the month is new, or was never fetched for one of this job's filters.
            val knownMatches =
                importedArchive?.matchingGames(request.timeControls, request.playerColor ?: PlayerColor.BOTH)

            if (importedArchive != null && knownMatches != null) {
                log.info(
                    "Archive {} ({}) already imported for user {} ({} matching games), skipping HTTP download.",
                    archiveUrl,
                    yearMonth,
                    account.username,
                    knownMatches,
                )
                skipped += knownMatches
                found += knownMatches
                processed += knownMatches
                derivedProcessingCoordinator.processDerivedArchive(account, job.appUser, importedArchive)
                transactionTemplate.executeWithoutResult {
                    persistImportProgress(claim, imported, skipped, processed, found, eligibleSelected)
                }
                continue
            }

            val remainingCap = maxEligible?.let { (it - eligibleSelected).coerceAtLeast(0) }
            val res = monthImportCoordinator.importMonth(account, job.appUser, archiveUrl, yearMonth, isPastMonth, request, remainingCap)
            imported += res.imported
            skipped += res.skipped
            processed += res.processed
            found += res.found
            eligibleSelected += res.imported
            transactionTemplate.executeWithoutResult {
                persistImportProgress(claim, imported, skipped, processed, found, eligibleSelected)
            }
        }

        completeJobImport(claim, imported, skipped, processed, found, eligibleSelected)
        log.info("Import job {} completed: {} imported, {} already imported / skipped", job.id, imported, skipped)
        prepareSimilarityTokens(account)
    }

    /**
     * Queues the account's dynamic similarity preparation once the job is COMPLETED. It only writes rows and offers ids
     * to a bounded queue (no engine work), and a failure is logged, never propagated: the import already succeeded.
     */
    private fun prepareSimilarityTokens(account: ChessAccount) {
        try {
            similarityPreparationService?.prepare(account.id)
        } catch (ex: Exception) {
            log.error("Could not queue similarity preparation for account {}", account.id, ex)
        }
    }

    private fun parseArchiveYearMonth(archiveUrl: String): String {
        val parts = archiveUrl.split("/")
        return if (parts.size >= 2) "${parts[parts.size - 2]}-${parts[parts.size - 1]}" else ""
    }

    private fun fetchImportedArchives(account: ChessAccount): Map<String, ImportedArchive> =
        transactionTemplate.execute {
            importedArchiveRepository.findByChessAccount(account).associateBy { it.archiveUrl }
        } ?: emptyMap()

    private fun completeJobImport(
        claim: AsyncJobClaim,
        imported: Int,
        skipped: Int,
        processed: Int,
        found: Int,
        eligibleSelected: Int,
    ) {
        transactionTemplate.executeWithoutResult {
            val current = claimLockedJob(claim) ?: return@executeWithoutResult
            current.gamesImported = imported
            current.gamesSkipped = skipped
            current.gamesProcessed = processed
            current.gamesFound = found
            current.eligibleGamesSelected = eligibleSelected
            current.workerToken = null
            current.leaseExpiresAt = null
            updateJobStatus(current, "COMPLETED")
        }
    }

    /**
     * Crash recovery for import jobs: PROCESSING jobs whose lease lapsed and QUEUED jobs whose task never
     * started. Each is handed to the import executor; the sweep itself never runs an import.
     */
    @Scheduled(
        fixedDelayString = "\${chessprobe.import.stale-job-recovery-interval-ms:300000}",
        initialDelayString = "\${chessprobe.import.stale-job-recovery-initial-delay-ms:300000}",
    )
    fun sweepStaleImportJobs() {
        recoverStaleImportJobs(Instant.now())
    }

    /** Recovers stale jobs as of now; see the overload taking `now`. */
    fun recoverStaleImportJobs(): List<UUID> = recoverStaleImportJobs(Instant.now())

    /**
     * Re-runs every PROCESSING job whose worker lease had expired at [now], synchronously on the
     * calling thread (the internal call bypasses `@Async`).
     *
     * Returns the ids whose re-run did not throw (an import failure is recorded on the job, not
     * thrown); a job that throws is logged and left out, and the others still run.
     */
    fun recoverStaleImportJobs(now: Instant): List<UUID> {
        val staleJobIds =
            transactionTemplate.execute {
                asyncJobRepository.findStaleProcessingJobIds(now) +
                    asyncJobRepository.findStaleQueuedJobIds(now.minusMillis(staleQueuedJobThresholdMs))
            } ?: emptyList()
        if (staleJobIds.isEmpty()) return emptyList()

        log.info("Recovering {} abandoned import job(s)", staleJobIds.size)
        val asyncSelf = self // resolved outside runCatching so a missing proxy fails loudly
        return staleJobIds.filter { jobId ->
            runCatching { asyncSelf.executeImportJob(jobId) }
                .onFailure { log.error("Stale import job {} could not be recovered", jobId, it) }
                .isSuccess
        }
    }

    private data class AsyncJobClaim(
        val job: AsyncJob,
        val workerToken: UUID,
    )

    private fun claimForExecution(jobId: UUID): AsyncJobClaim? =
        transactionTemplate.execute {
            val now = Instant.now()
            val job =
                asyncJobRepository.findByIdForUpdate(jobId)
                    ?: asyncJobRepository.findAnyByIdForUpdate(jobId)
                    ?: throw IllegalStateException("AsyncJob not found: $jobId")

            val reclaimingStale = job.status == "PROCESSING" && isAsyncJobLeaseStale(job, now)
            if (job.status != "QUEUED" && !reclaimingStale) {
                return@execute null
            }
            if (!isExecutable(job)) {
                job.status = "FAILED"
                job.failureReason = ImportFailureReason.INTERNAL
                job.workerToken = null
                job.leaseExpiresAt = null
                job.updatedAt = Instant.now()
                asyncJobRepository.saveAndFlush(job)
                return@execute null
            }

            val workerToken = UUID.randomUUID()
            job.status = "PROCESSING"
            job.workerToken = workerToken
            job.startedAt = now
            job.leaseExpiresAt = now.plus(ASYNC_JOB_LEASE)
            job.updatedAt = now
            asyncJobRepository.saveAndFlush(job)
            AsyncJobClaim(job, workerToken)
        }

    /**
     * Compatibility entry point for callers that still pass the original
     * request. The request is ignored after insertion; workers always reload
     * the immutable persisted configuration.
     */
    @Async
    fun executeImportJob(
        jobId: UUID,
        @Suppress("UNUSED_PARAMETER") request: ImportGamesRequest,
    ) {
        executeImportJob(jobId)
    }

    private fun requestFromJob(job: AsyncJob): ImportGamesRequest =
        ImportGamesRequest(
            accountId = job.chessAccount?.id,
            platform = runCatching { Platform.valueOf(job.platform) }.getOrNull(),
            username = job.username,
            timeControls =
                job.timeControlsCsv
                    ?.split(',')
                    ?.mapNotNull { runCatching { TimeControl.valueOf(it) }.getOrNull() }
                    ?: emptyList(),
            playerColor = runCatching { PlayerColor.valueOf(job.playerColor ?: "") }.getOrNull(),
            fromDate = job.fromDate,
            toDate = job.toDate,
            multiPv = job.analysisMultiPv,
            maxEligibleGames = job.maxEligibleGames,
        )

    private fun isExecutable(job: AsyncJob): Boolean =
        runCatching {
            job.validateConfiguration()
            val account = job.chessAccount ?: return@runCatching false
            job.configurationState == AsyncJob.CONFIGURATION_READY &&
                account.platform == job.platform &&
                account.username.equals(job.username, ignoreCase = true) &&
                job.playerColor in AsyncJob.ALLOWED_PLAYER_COLORS &&
                !job.timeControlsCsv.isNullOrBlank()
        }.getOrDefault(false)

    private fun persistImportProgress(
        claim: AsyncJobClaim,
        imported: Int,
        skipped: Int,
        processed: Int,
        found: Int,
        eligibleSelected: Int,
    ) {
        val job = claimLockedJob(claim) ?: return
        job.gamesImported = imported
        job.gamesSkipped = skipped
        job.gamesProcessed = processed
        job.gamesFound = found
        job.eligibleGamesSelected = eligibleSelected
        renewJobLease(job)
        asyncJobRepository.save(job)
    }

    private fun updateJobStatus(
        job: AsyncJob,
        status: String,
    ) {
        job.status = status
        job.updatedAt = Instant.now()
        asyncJobRepository.save(job)
    }

    private fun claimLockedJob(claim: AsyncJobClaim): AsyncJob? {
        val job = asyncJobRepository.findAnyByIdForUpdate(claim.job.id) ?: return null
        if (job.workerToken != claim.workerToken || job.status !in setOf("PROCESSING", "COMPLETED")) {
            log.warn("Skipping stale async job write for job {}", claim.job.id)
            return null
        }
        if (job.status == "PROCESSING") {
            renewJobLease(job)
        }
        return job
    }

    private fun renewJobLease(job: AsyncJob) {
        val now = Instant.now()
        job.leaseExpiresAt = now.plus(ASYNC_JOB_LEASE)
        job.updatedAt = now
    }

    private fun isAsyncJobLeaseStale(
        job: AsyncJob,
        now: Instant,
    ): Boolean = job.leaseExpiresAt?.isAfter(now) != true

    private fun fetchArchiveUrls(
        username: String,
        fromDate: String?,
        toDate: String?,
    ): List<String> {
        val allArchives = chessComClient.fetchArchiveUrls(username)

        return allArchives.filter { archiveUrl ->
            val parts = archiveUrl.split("/")
            if (parts.size >= 2) {
                val year = parts[parts.size - 2]
                val month = parts[parts.size - 1]
                val archiveMonth = "$year-$month"

                val afterFrom = fromDate == null || archiveMonth >= fromDate
                val beforeTo = toDate == null || archiveMonth <= toDate
                afterFrom && beforeTo
            } else {
                false
            }
        }
    }
}

/**
 * Outcome of [GameImportService.startImportJob]: the account's import [job], and whether the request [adopted] one
 * that was already active (`true`) instead of creating it (`false`).
 */
data class ImportJobStart(
    val job: AsyncJob,
    val adopted: Boolean,
)

/**
 * The unique index on active jobs rejected an insert, which the account row lock should make impossible;
 * mapped to HTTP 409 `CONFLICT`.
 */
class ActiveImportJobException(
    message: String,
) : RuntimeException(message)
