import { useCallback, useEffect, useRef, useState } from 'react';
import {
  cancelRecurringDiscoveryJob,
  DiscoveryApiError,
  fetchActiveDiscoveryJob,
  fetchClusterFreshness,
  fetchRecurringWeaknesses,
  getRecurringDiscoveryJobStatus,
  triggerRecurringDiscovery,
  type ClusterFreshnessResponse,
  type RecurringDiscoveryJobResponse,
  type RecurringWeaknessResponse,
} from '@/services/api';
import { readDiscoveryToken, storeDiscoveryToken } from '@/utils/browserStores';
import { errorMessageOf } from '@/utils/errorMessage';

// Transient failures (network, 5xx) are retried for ~15s; access or not-found errors stop at once.
export const MAX_DISCOVERY_POLL_FAILURES = 10;
const POLL_MS = 1500;
const isTerminalPollError = (err: unknown) =>
  err instanceof DiscoveryApiError && [401, 403, 404].includes(err.status);
const isRunning = (job: RecurringDiscoveryJobResponse | null) =>
  job?.status === 'QUEUED' || job?.status === 'PROCESSING';

interface Account {
  accountId?: string;
  username?: string;
}

export interface ClusterLibrary {
  clusters: RecurringWeaknessResponse[];
  freshness: ClusterFreshnessResponse;
}

/** The stored list and its freshness. A read overtaken by a newer one, or outliving the page, is dropped. */
function useStoredClusters({ accountId, username }: Account, onLoaded?: (clusters: RecurringWeaknessResponse[]) => void) {
  const [library, setLibrary] = useState<ClusterLibrary | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const readRef = useRef(0);
  const onLoadedRef = useRef(onLoaded);
  useEffect(() => {
    onLoadedRef.current = onLoaded;
  });
  useEffect(
    () => () => {
      readRef.current += 1;
    },
    []
  );

  const load = useCallback(async () => {
    const read = ++readRef.current;
    setLoadError(null);
    try {
      const [clusters, freshness] = await Promise.all([
        fetchRecurringWeaknesses(accountId, username),
        fetchClusterFreshness(accountId, username),
      ]);
      if (read !== readRef.current) return;
      setLibrary({ clusters, freshness });
      onLoadedRef.current?.(clusters);
    } catch (err: unknown) {
      if (read !== readRef.current) return;
      console.error('Failed to load recurring weaknesses:', err);
      setLoadError(errorMessageOf(err) ?? 'Unknown error');
    }
    setIsLoading(false);
  }, [accountId, username]);

  const retryLoad = () => {
    setIsLoading(!library);
    void load();
  };
  return { library, isLoading, loadError, load, retryLoad };
}

/** The job being followed, with the token that authorizes a guest's (status reads omit it). */
function useFollowedJob({ accountId, username }: Account, reload: () => Promise<void>) {
  const [job, setJob] = useState<RecurringDiscoveryJobResponse | null>(null);
  const [jobError, setJobError] = useState<string | null>(null);
  const tokenRef = useRef<string | null>(null);

  const forgetToken = useCallback(() => {
    tokenRef.current = null;
    if (!accountId) storeDiscoveryToken(username, null);
  }, [accountId, username]);

  /** Applies a job answered by a start, poll or cancel. */
  const applyJob = useCallback(
    (next: RecurringDiscoveryJobResponse) => {
      setJob(next);
      if (!isRunning(next)) forgetToken();
      if (next.status === 'COMPLETED') void reload();
    },
    [forgetToken, reload]
  );

  /** Picks up the account's running job, if any. A failed read is ignored: a later start answers 409. */
  const adoptActiveJob = useCallback(async () => {
    tokenRef.current = accountId ? null : readDiscoveryToken(username);
    try {
      const active = await fetchActiveDiscoveryJob(accountId, username, tokenRef.current);
      if (active) setJob(active);
      else forgetToken();
    } catch (err) {
      console.error('Failed to read the running discovery job:', err);
    }
  }, [accountId, username, forgetToken]);

  return { job, setJob, jobError, setJobError, tokenRef, forgetToken, applyJob, adoptActiveJob };
}

type FollowedJob = ReturnType<typeof useFollowedJob>;

function useJobPolling({ job, setJob, setJobError, tokenRef, forgetToken, applyJob }: FollowedJob, cancelledRef: React.RefObject<string | null>) {
  const failuresRef = useRef(0);
  const jobId = job?.jobId;
  useEffect(() => {
    failuresRef.current = 0;
  }, [jobId]);

  useEffect(() => {
    if (!job || !isRunning(job)) return;
    // A poll already awaiting its response when this effect is cleaned up (cancel, new job, unmount) must not
    // write its stale result back. A cancel is also marked at once: the cleanup only runs after the next render.
    let isStale = false;
    const isSuperseded = () => isStale || cancelledRef.current === job.jobId;
    const timer = setTimeout(async () => {
      try {
        const updated = await getRecurringDiscoveryJobStatus(job.jobId, tokenRef.current);
        if (isSuperseded()) return;
        failuresRef.current = 0;
        applyJob(updated);
      } catch (err) {
        if (isSuperseded()) return;
        console.error('Failed polling discovery job:', err);
        failuresRef.current += 1;
        if (isTerminalPollError(err) || failuresRef.current >= MAX_DISCOVERY_POLL_FAILURES) {
          // Stop instead of polling a rejected or unreachable job forever.
          setJobError(errorMessageOf(err) ?? 'Lost track of the discovery job');
          forgetToken();
          setJob(null);
        } else {
          setJob((current) => (current ? { ...current } : current));
        }
      }
    }, POLL_MS);
    return () => {
      isStale = true;
      clearTimeout(timer);
    };
  }, [job, setJob, setJobError, tokenRef, forgetToken, applyJob, cancelledRef]);
}

/** Starting and cancelling a build. */
function useBuildActions({ accountId, username }: Account, followed: FollowedJob, cancelledRef: React.RefObject<string | null>) {
  const { job, setJobError, tokenRef, applyJob, adoptActiveJob } = followed;
  const [isStarting, setIsStarting] = useState(false);
  const [isCancelling, setIsCancelling] = useState(false);
  const startingRef = useRef(false);

  const start = async (rebuild: boolean) => {
    if (startingRef.current || isRunning(job)) return;
    startingRef.current = true;
    setIsStarting(true);
    setJobError(null);
    try {
      const started = await triggerRecurringDiscovery({
        ...(accountId ? { accountId } : { username }),
        ...(rebuild ? { rebuild } : {}),
      });
      // Stored even if the page has gone, so returning to it can still follow the job.
      if (!accountId) storeDiscoveryToken(username, started.guestAccessToken ?? null);
      tokenRef.current = started.guestAccessToken ?? null;
      cancelledRef.current = null;
      applyJob(started);
    } catch (err: unknown) {
      setJobError(errorMessageOf(err) ?? 'Failed to start discovery');
      if (err instanceof DiscoveryApiError && err.status === 409) await adoptActiveJob();
    } finally {
      startingRef.current = false;
      setIsStarting(false);
    }
  };

  const cancel = async () => {
    if (!job) return;
    setIsCancelling(true);
    setJobError(null);
    try {
      const cancelled = await cancelRecurringDiscoveryJob(job.jobId, tokenRef.current);
      cancelledRef.current = cancelled.jobId;
      // A cancel that lost the race to completion reports COMPLETED; its results are loaded.
      applyJob(cancelled);
    } catch (err) {
      console.error('Failed to cancel discovery job:', err);
      setJobError(errorMessageOf(err) ?? 'Failed to cancel discovery job');
    } finally {
      setIsCancelling(false);
    }
  };

  return { start, cancel, isStarting, isCancelling };
}

/**
 * The stored clusters of one account and its discovery job. The server is the only memory: each mount reads the
 * running job, then the list and freshness, and nothing starts a build but `start`. Mount it keyed by account, so
 * one account's reads and polls never reach another's page.
 */
export function useClusterLibrary({
  accountId,
  username,
  refreshKey,
  onLoaded,
}: Account & { refreshKey?: number; onLoaded?: (clusters: RecurringWeaknessResponse[]) => void }) {
  const stored = useStoredClusters({ accountId, username }, onLoaded);
  const followed = useFollowedJob({ accountId, username }, stored.load);
  const cancelledRef = useRef<string | null>(null);
  useJobPolling(followed, cancelledRef);
  const actions = useBuildActions({ accountId, username }, followed, cancelledRef);

  const { adoptActiveJob, setJob, setJobError, job, jobError } = followed;
  const { load } = stored;
  useEffect(() => {
    let isStale = false;
    // The job first, so a build that ends during these reads is either polled or already in the list.
    void adoptActiveJob().then(() => (isStale ? undefined : load()));
    return () => {
      isStale = true;
    };
  }, [adoptActiveJob, load]);

  const seenRefreshKey = useRef(refreshKey);
  useEffect(() => {
    if (seenRefreshKey.current === refreshKey) return;
    seenRefreshKey.current = refreshKey;
    queueMicrotask(() => void load());
  }, [refreshKey, load]);

  return {
    ...stored,
    ...actions,
    job,
    isBuilding: isRunning(job),
    jobError,
    dismissJobError: () => setJobError(null),
    dismissJob: () => setJob(null),
  };
}
