import { useEffect, useRef, useState } from 'react';
import { AnalysisError, fetchAnalysisStatus, startAnalysis, type AccountAnalysis } from '@/services/api';
import { activeUsernameStore, readAnalysisToken, storeAnalysisToken } from '@/utils/browserStores';

export const ANALYSIS_POLL_MS = 2000;

interface Read {
  key: string;
  status: AccountAnalysis | null;
  /** A guest's read was refused: a run exists that only its token may see. */
  needsToken: boolean;
}

export interface AccountAnalysisControl {
  /** `null` until read, or when only the run's token could read it. */
  status: AccountAnalysis | null;
  needsToken: boolean;
  isStarting: boolean;
  startError: string | null;
  start: () => void;
}

const selectorOf = (accountId: string | undefined, key: string) => (accountId ? { accountId } : { username: key });
const tokenFor = (accountId: string | undefined, key: string) => (accountId ? null : readAnalysisToken(key));

/** What a failed read means, or `null` when it is only worth trying again. */
function answerOf(error: unknown, accountId: string | undefined, key: string): Read | null {
  const code = error instanceof AnalysisError ? error.status : 0;
  // A guest's username nothing was imported for, and a run only its starter may see, are answers.
  if (code === 404) return { key, status: { state: 'NO_GAMES' }, needsToken: false };
  if (code === 401 && !accountId) return { key, status: null, needsToken: true };
  // Any other refusal of the request itself will be refused again.
  if (code >= 400 && code < 500 && code !== 429) return { key, status: null, needsToken: false };
  return null;
}

/** Reads the status on every change of account, `refreshKey` or `started`, and polls while an analysis runs. */
function useStatusRead(key: string, accountId: string | undefined, refreshKey: string | undefined, started: number) {
  const [read, setRead] = useState<Read | null>(null);
  useEffect(() => {
    if (!key) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const status = await fetchAnalysisStatus(selectorOf(accountId, key), tokenFor(accountId, key));
        if (cancelled) return;
        setRead({ key, status, needsToken: false });
        if (status.state === 'RUNNING') timer = setTimeout(poll, ANALYSIS_POLL_MS);
      } catch (error: unknown) {
        if (cancelled) return;
        const answer = answerOf(error, accountId, key);
        if (answer) setRead(answer);
        else {
          console.error('Error reading the analysis status:', error);
          timer = setTimeout(poll, ANALYSIS_POLL_MS);
        }
      }
    };
    void poll();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [key, accountId, refreshKey, started]);
  return [read, setRead] as const;
}

/** What one account may see: a read or a start for another is never shown. */
function viewOf(
  key: string,
  read: Read | null,
  starting: { key: string; error: string | null; busy: boolean } | null
): Omit<AccountAnalysisControl, 'start'> {
  const current = key && read?.key === key ? read : { status: null, needsToken: false };
  const mine = starting?.key === key ? starting : { busy: false, error: null };
  return { status: current.status, needsToken: current.needsToken, isStarting: mine.busy, startError: mine.error };
}

const startError = (error: unknown) =>
  error instanceof AnalysisError && error.status === 409
    ? 'An analysis is already running for this account.'
    : "We couldn't start the analysis.";

/**
 * The one reader and starter of the account's analysis. Pass an owned `accountId` when signed in, a `username` as a
 * guest, and neither to stay idle. The server is the only memory: it is read on every account and `refreshKey`
 * change, and polled while an analysis runs.
 */
export function useAccountAnalysis(accountId?: string, username?: string, refreshKey?: string): AccountAnalysisControl {
  const key = accountId ?? username ?? '';
  const [starting, setStarting] = useState<{ key: string; error: string | null; busy: boolean } | null>(null);
  const [started, setStarted] = useState(0);
  const [read, setRead] = useStatusRead(key, accountId, refreshKey, started);
  const keyRef = useRef(key);
  const startingRef = useRef(new Set<string>());
  useEffect(() => {
    keyRef.current = key;
  }, [key]);

  const start = async () => {
    if (!key || startingRef.current.has(key)) return;
    startingRef.current.add(key);
    setStarting({ key, busy: true, error: null });
    try {
      const status = await startAnalysis(selectorOf(accountId, key), tokenFor(accountId, key));
      // Any answer may carry a new token, and the old one stops working with it.
      if (!accountId && status.accessToken && activeUsernameStore.getSnapshot() === key) {
        storeAnalysisToken(key, status.accessToken);
      }
      setStarting({ key, busy: false, error: null });
      if (keyRef.current !== key) return;
      setRead({ key, status, needsToken: false });
      setStarted((count) => count + 1);
    } catch (error: unknown) {
      console.error('Error starting the analysis:', error);
      setStarting({ key, busy: false, error: startError(error) });
    } finally {
      startingRef.current.delete(key);
    }
  };

  return { ...viewOf(key, read, starting), start: () => void start() };
}
