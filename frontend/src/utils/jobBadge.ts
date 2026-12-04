import type { AccountAnalysis, JobStatusResponse, SessionState } from '../services/api';

export const isImportRunning = (job: Pick<JobStatusResponse, 'status'> | null | undefined) =>
  job?.status === 'QUEUED' || job?.status === 'PROCESSING';

/**
 * The stored import record this session may show. Signed in, a record shows only to its own account (it stays stored,
 * unseen, while disconnected); while the session is not settled nothing shows, so an ended session's job never does.
 */
export function visibleImportJob<T extends JobStatusResponse>(
  job: T | null,
  sessionStatus: SessionState['status'],
  connectedAccountId: string | undefined
): T | null {
  if (sessionStatus === 'unauthenticated') return job;
  if (sessionStatus !== 'authenticated' || !connectedAccountId) return null;
  return job?.accountId && job.accountId !== connectedAccountId ? null : job;
}

/** The "Import Games" tab's badge: what is running, in plain words, or `null`. The server sends no import total. */
export function jobBadgeText(job: JobStatusResponse | null, analysis: AccountAnalysis | null): string | null {
  const parts: string[] = [];
  if (job && isImportRunning(job)) {
    const games = job.gamesImported + job.gamesSkipped;
    parts.push(games > 0 ? `Importing games: ${games.toLocaleString('en-US')}` : 'Importing games');
  }
  if (analysis?.state === 'RUNNING') {
    const total = analysis.positionsTotal ?? 0;
    parts.push(`Analysing ${total > 0 ? Math.floor((100 * (analysis.positionsAnalysed ?? 0)) / total) : 0}%`);
  }
  return parts.join(' · ') || null;
}
