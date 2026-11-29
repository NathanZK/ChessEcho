package com.chessprobe.service

import com.chessprobe.domain.ArchiveDerivedStatus
import com.chessprobe.domain.AsyncJob
import com.chessprobe.repository.ArchiveDerivedProcessingRepository
import com.chessprobe.repository.AsyncJobRepository
import org.springframework.stereotype.Service
import java.time.YearMonth
import java.time.ZoneOffset
import java.util.UUID

/** Read-side lookup of async import jobs and the derived-processing status of their archive range. */
@Service
class ImportJobStatusService(
    private val asyncJobRepository: AsyncJobRepository,
    private val archiveDerivedProcessingRepository: ArchiveDerivedProcessingRepository,
) {
    /**
     * Loads the job, preferring the fetch that eagerly joins its chess account.
     *
     * @throws NoSuchElementException when no job has [id].
     */
    fun findJob(id: UUID): AsyncJob =
        asyncJobRepository.findByIdWithAccount(id)
            ?: asyncJobRepository.findById(id).orElseThrow { NoSuchElementException("Job not found: $id") }

    /**
     * Derived-processing status for **this job's requested archive range only**.
     *
     * Scoping rules, all of which are deliberate:
     *  - Only archives of the job's own account are considered, and only those
     *    whose `yearMonth` falls inside the job's requested `[fromDate, toDate]`
     *    range. An unrelated archive from an earlier, differently scoped import
     *    is never reported here. An absent bound means the job really did request
     *    an unbounded side of the range, so archives on that side are in scope.
     *  - The upper bound is additionally clamped below the current month. The
     *    current month is intentionally not recorded as an `imported_archive`,
     *    because it is still growing, so it has no durable derived-processing
     *    unit to report. A current-month-only import therefore reports no derived
     *    status; its derived outcome is carried by the job's own status.
     *  - A job that has not started yet cannot describe derived work, so it
     *    reports nothing rather than echoing a previous job's archives.
     *  - No in-scope archive (nothing imported yet, or a current-month-only
     *    range) reports nothing rather than inventing a status.
     *
     * When several in-scope archives disagree, the least-complete status wins, so
     * the field never claims completion while a scoped archive is unfinished.
     */
    fun derivedStatusFor(job: AsyncJob): String? {
        val accountId = job.chessAccount?.id ?: return null
        if (job.status == "QUEUED") return null

        val currentMonth = YearMonth.now(ZoneOffset.UTC).toString()
        val fromMonth = job.fromDate
        val toMonth = job.toDate
        val scopedStatuses =
            archiveDerivedProcessingRepository
                .findDerivedStatusesByChessAccountId(accountId)
                .filter { view ->
                    view.yearMonth < currentMonth &&
                        (fromMonth == null || view.yearMonth >= fromMonth) &&
                        (toMonth == null || view.yearMonth <= toMonth)
                }.map { it.status }
        return when {
            scopedStatuses.isEmpty() -> null
            ArchiveDerivedStatus.FAILED in scopedStatuses -> ArchiveDerivedStatus.FAILED.name
            ArchiveDerivedStatus.PROCESSING in scopedStatuses -> ArchiveDerivedStatus.PROCESSING.name
            ArchiveDerivedStatus.PENDING in scopedStatuses -> ArchiveDerivedStatus.PENDING.name
            else -> ArchiveDerivedStatus.COMPLETED.name
        }
    }
}
