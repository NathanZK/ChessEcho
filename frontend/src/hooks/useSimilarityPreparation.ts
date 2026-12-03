import { useEffect, useState } from 'react';
import { fetchSimilarityPreparation, SimilarityPreparation } from '../services/api';

const POLL_MS = 3000;
const RETRY_MS = 10000;
/** The rows are seeded just after the import job completes, so an early read can still say NOT_STARTED. */
const NOT_STARTED_RECHECKS = 5;

/**
 * How far an account's positions are prepared for similar-position search, re-read while the preparation runs.
 * Pass an `accountId` when signed in, a `username` as a guest, and neither to stay idle. `null` until read.
 */
export function useSimilarityPreparation({
  accountId,
  username,
}: {
  accountId?: string;
  username?: string;
}): SimilarityPreparation | null {
  const [read, setRead] = useState<{ key: string; preparation: SimilarityPreparation } | null>(null);
  const key = accountId ?? username ?? '';

  useEffect(() => {
    if (!key) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    let rechecks = NOT_STARTED_RECHECKS;
    const poll = async () => {
      try {
        const preparation = await fetchSimilarityPreparation(accountId ? { accountId } : { username: key });
        if (cancelled) return;
        setRead({ key, preparation });
        if (preparation.state === 'RUNNING' || (preparation.state === 'NOT_STARTED' && rechecks-- > 0)) {
          timer = setTimeout(poll, POLL_MS);
        }
      } catch (error: unknown) {
        // The line is optional: stay quiet and try again.
        console.error('Error reading similarity preparation:', error);
        if (!cancelled) timer = setTimeout(poll, RETRY_MS);
      }
    };
    void poll();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [accountId, key]);

  // A read for another account is never shown.
  return read && read.key === key ? read.preparation : null;
}
