import { AccountSummary, JobStatusResponse } from '../services/api';
import type { DecisionSeverityCategory, SimilarLevel } from './severityNames';
import { parseFenInput } from './positionImport';

type Listener = () => void;

export interface BrowserStore<T> {
  getSnapshot: () => T;
  getServerSnapshot: () => T;
  subscribe: (listener: Listener) => () => void;
  set: (value: T) => void;
  invalidate: () => void;
}

interface StoreDefinition<T> {
  read: () => T;
  fallback: () => T;
  persist?: (value: T) => void;
  watch?: (onExternalChange: () => void) => () => void;
}

export function createStore<T>(definition: StoreDefinition<T>): BrowserStore<T> {
  let snapshot: T | undefined;
  let loaded = false;
  let stopWatching: (() => void) | null = null;
  const listeners = new Set<Listener>();

  const clear = () => {
    loaded = false;
    snapshot = undefined;
  };

  const notify = () => {
    listeners.forEach((listener) => listener());
  };

  const getSnapshot = (): T => {
    if (!loaded) {
      try {
        snapshot = definition.read();
      } catch {
        snapshot = definition.fallback();
      }
      loaded = true;
    }
    return snapshot as T;
  };

  return {
    getSnapshot,
    getServerSnapshot: definition.fallback,
    subscribe(listener) {
      listeners.add(listener);
      if (listeners.size === 1 && definition.watch) {
        stopWatching = definition.watch(() => {
          clear();
          notify();
        });
      }
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) {
          stopWatching?.();
          stopWatching = null;
          clear();
        }
      };
    },
    set(value) {
      try {
        definition.persist?.(value);
      } catch {
        // Storage unavailable; the snapshot still moves.
      }
      snapshot = value;
      loaded = true;
      notify();
    },
    invalidate() {
      clear();
      notify();
    },
  };
}

export type TabValue =
  | 'puzzles'
  | 'weaknesses'
  | 'weakness-analysis'
  | 'long-decisions'
  | 'similar-positions'
  | 'import'
  | 'game-analysis'
  | 'progress';

const USERNAME_KEY = 'chessecho_username';
export const ACCOUNT_KEY = 'chessecho_active_account';
const JOB_KEY = 'chessecho_active_job';
const SESSION_USER_KEY = 'chessecho_session_user';
const PUZZLE_ID_KEY = 'chessecho_puzzle_id';
/** `{username, token}` of a guest's running discovery job, kept for the tab so a reload can follow it. */
const DISCOVERY_JOB_KEY = 'chessecho_discovery_job';

export function readDiscoveryToken(username?: string): string | null {
  try {
    const stored = JSON.parse(window.sessionStorage.getItem(DISCOVERY_JOB_KEY) ?? 'null') as { username?: string; token?: string } | null;
    return stored && stored.username === username ? stored.token ?? null : null;
  } catch {
    return null;
  }
}

export function storeDiscoveryToken(username: string | undefined, token: string | null): void {
  try {
    if (username && token) window.sessionStorage.setItem(DISCOVERY_JOB_KEY, JSON.stringify({ username, token }));
    else window.sessionStorage.removeItem(DISCOVERY_JOB_KEY);
  } catch {
    // Storage unavailable: the job is followed until the page is left.
  }
}
/**
 * `{username, token}` of a guest's analyses (account and games share one token), kept for the tab so a reload can
 * still read their progress. Only a sign-out or a change of account removes it.
 */
const ANALYSIS_TOKEN_KEY = 'chessecho_analysis_token';

export function readAnalysisToken(username?: string): string | null {
  try {
    const stored = JSON.parse(window.sessionStorage.getItem(ANALYSIS_TOKEN_KEY) ?? 'null') as { username?: string; token?: string } | null;
    return stored && stored.username === username ? stored.token ?? null : null;
  } catch {
    return null;
  }
}

export function storeAnalysisToken(username: string, token: string): void {
  try {
    window.sessionStorage.setItem(ANALYSIS_TOKEN_KEY, JSON.stringify({ username, token }));
  } catch {
    // Storage unavailable: the analysis is followed until the page is reloaded.
  }
}

/**
 * Keys earlier versions wrote for filters, thresholds and the last tab. Nothing writes them any more; they are
 * removed with the personal data so an old browser profile does not carry them across a sign-out.
 */
const RETIRED_KEYS = [
  'chessecho_min_mistake_count',
  'chessecho_min_eval_loss',
  'chessecho_puzzle_color_filter',
  'chessecho_weakness_color_filter',
  'chessecho_similarity_alpha',
  'chessprobe_active_tab',
];

export const isTab = (value: string | null): value is TabValue =>
  value === 'puzzles' ||
  value === 'weaknesses' ||
  value === 'weakness-analysis' ||
  value === 'long-decisions' ||
  value === 'similar-positions' ||
  value === 'import' ||
  value === 'game-analysis' ||
  value === 'progress';

const readHashTab = (): TabValue | null => {
  // A link may carry parameters after the tab ("#similar-positions?fen=…").
  const hash = window.location.hash.replace('#', '').split('?')[0];
  return isTab(hash) ? hash : null;
};

/** The explored position a `#puzzles?fen=…&from=…` link carries, or null when there is none that can be played. */
export const readExplorationLink = (): { fen: string; from: TabValue } | null => {
  if (typeof window === 'undefined') return null;
  const [tab, query] = window.location.hash.slice(1).split('?');
  const params = new URLSearchParams(query);
  const parsed = tab === 'puzzles' ? parseFenInput(params.get('fen') ?? '') : null;
  const from = params.get('from');
  return parsed?.ok ? { fen: parsed.fen, from: isTab(from) ? from : DEFAULT_TAB } : null;
};

/** The tab the app opens on when the address names none. The last tab is not stored. */
export const DEFAULT_TAB: TabValue = 'weaknesses';

export const activeTabStore = createStore<TabValue>({
  read: () => readHashTab() ?? DEFAULT_TAB,
  fallback: () => DEFAULT_TAB,
  watch: (onExternalChange) => {
    const syncHash = () => {
      if (!readHashTab()) return;
      onExternalChange();
    };
    window.addEventListener('hashchange', syncHash);
    window.addEventListener('popstate', syncHash);
    return () => {
      window.removeEventListener('hashchange', syncHash);
      window.removeEventListener('popstate', syncHash);
    };
  },
});

export const activeUsernameStore = createStore<string | undefined>({
  read: () => window.localStorage.getItem(USERNAME_KEY) || undefined,
  fallback: () => undefined,
  persist: (value) => {
    if (value) {
      window.localStorage.setItem(USERNAME_KEY, value);
    } else {
      window.localStorage.removeItem(USERNAME_KEY);
    }
  },
});

/**
 * The selected account is display context only. Authorization remains the
 * server-side session plus the account UUID sent to authenticated endpoints.
 */
export const activeAccountStore = createStore<AccountSummary | undefined>({
  read: () => {
    const saved = window.localStorage.getItem(ACCOUNT_KEY);
    if (!saved) return undefined;
    try {
      const account = JSON.parse(saved) as AccountSummary;
      return account.id && account.platform && account.username ? account : undefined;
    } catch {
      return undefined;
    }
  },
  fallback: () => undefined,
  persist: (value) => {
    if (value) {
      window.localStorage.setItem(ACCOUNT_KEY, JSON.stringify(value));
    } else {
      window.localStorage.removeItem(ACCOUNT_KEY);
    }
  },
  watch: (onExternalChange) => {
    const handleStorage = (event: StorageEvent) => {
      if (event.key === ACCOUNT_KEY || event.key === null) {
        onExternalChange();
      }
    };
    const handleAccountChange = () => {
      onExternalChange();
    };
    window.addEventListener('storage', handleStorage);
    window.addEventListener('chessecho_active_account_change', handleAccountChange);
    return () => {
      window.removeEventListener('storage', handleStorage);
      window.removeEventListener('chessecho_active_account_change', handleAccountChange);
    };
  },
});

/** The stored import. The two flags are this browser's own and say why the page is following it. */
export type ImportRecord = JobStatusResponse & {
  /** The start found this import already running. */
  adopted?: boolean;
  /** The account was disconnected while this import ran. */
  resumed?: boolean;
};

export const activeJobStore = createStore<ImportRecord | null>({
  read: () => {
    const savedUser = window.localStorage.getItem(USERNAME_KEY);
    const savedAccount = window.localStorage.getItem(ACCOUNT_KEY);
    // A signed-in person who disconnected has neither, and keeps the record for when they connect again.
    if (!savedUser && !savedAccount && !window.localStorage.getItem(SESSION_USER_KEY)) {
      window.localStorage.removeItem(JOB_KEY);
      return null;
    }
    const saved = window.localStorage.getItem(JOB_KEY);
    if (!saved) return null;
    try {
      const job = JSON.parse(saved) as JobStatusResponse;
      if (job.accountId && savedAccount) {
        const account = JSON.parse(savedAccount) as AccountSummary;
        if (account.id !== job.accountId) {
          window.localStorage.removeItem(JOB_KEY);
          return null;
        }
      }
      return job;
    } catch {
      // Invalid JSON: the stored value is deliberately retained.
      return null;
    }
  },
  fallback: () => null,
  persist: (value) => {
    if (value) {
      window.localStorage.setItem(JOB_KEY, JSON.stringify(value));
    } else {
      window.localStorage.removeItem(JOB_KEY);
    }
  },
});

/** A running import carries on through Disconnect: marks the record so the page says it is following it. */
export const keepRunningImport = () => {
  const job = activeJobStore.getSnapshot();
  if (job?.status === 'QUEUED' || job?.status === 'PROCESSING') {
    activeJobStore.set({ ...job, resumed: true });
  }
};

const clearAccountScopedState = (clearUsername: boolean) => {
  activeAccountStore.set(undefined);
  try {
    [PUZZLE_ID_KEY, ...RETIRED_KEYS].forEach((key) => window.localStorage.removeItem(key));
    window.sessionStorage.removeItem(DISCOVERY_JOB_KEY);
    window.sessionStorage.removeItem(ANALYSIS_TOKEN_KEY);
  } catch {
    // Storage unavailable: nothing was written either.
  }
  if (clearUsername) {
    activeUsernameStore.set(undefined);
  }
};

/**
 * Reconciles persisted account context with the server-authenticated identity.
 * Returns false when an authenticated response lacks a stable user identity.
 */
export const reconcileSessionStorageOwner = (userId: string | undefined): boolean => {
  const previousUserId = window.localStorage.getItem(SESSION_USER_KEY);
  if (!userId) {
    window.localStorage.removeItem(SESSION_USER_KEY);
    if (previousUserId !== null) {
      activeJobStore.set(null);
      clearAccountScopedState(true);
    }
    return false;
  }

  if (previousUserId !== userId) {
    activeJobStore.set(null);
    clearAccountScopedState(true);
  }
  window.localStorage.setItem(SESSION_USER_KEY, userId);
  return true;
};

/**
 * Drops the query string from the address, including one after the tab, keeping the path and the tab. A typed-in or
 * searched position can be carried in the link, and signing out must not leave it there for the next person.
 */
export const clearPersonalAddressState = () => {
  if (typeof window === 'undefined') return;
  const { pathname, search, hash } = window.location;
  if (!search && !hash.includes('?')) return;
  window.history.replaceState(window.history.state, '', `${pathname}${hash.split('?')[0]}`);
};

/** Forgets the connected account. The import record stays: only a sign-out or another user removes it. */
export const clearAuthenticatedAccountState = () => {
  clearAccountScopedState(true);
};

export interface GameAnalysisReturnSnapshot {
  /** The account id or guest username that had the game open: no other may reopen it. */
  owner?: string;
  gameId: string;
  plyNumber: number | null;
  evalLossThreshold: number;
  timingFilters: DecisionSeverityCategory[];
  sidebarTab?: 'moves' | 'similar';
  wholeGame?: boolean;
  expandedSections?: {
    structural?: boolean;
    dynamic?: boolean;
  };
}

export const DEFAULT_SIMILARITY_ALPHA = 0.6;

/** The results menu of Similar Positions; the choice is remembered, also across sign-out (PO-DEC-17). */
export const SIMILAR_COUNTS = [10, 20];
const SIMILAR_COUNT_KEY = 'chessecho_similar_count';

export const similarCountStore = createStore<number>({
  read: () => SIMILAR_COUNTS.find((count) => String(count) === window.localStorage.getItem(SIMILAR_COUNT_KEY)) ?? SIMILAR_COUNTS[0],
  fallback: () => SIMILAR_COUNTS[0],
  persist: (value) => window.localStorage.setItem(SIMILAR_COUNT_KEY, String(value)),
});

/** The counts a similar-positions search of My Games offers (F101). */
export const ANALYSIS_SIMILAR_COUNTS = [5, 10, 20];

export interface SimilarPrefs {
  level: SimilarLevel;
  structural: number;
  dynamic: number;
}

const SIMILAR_PREFS_KEY = 'chessecho_analysis_similar';
const DEFAULT_SIMILAR_PREFS: SimilarPrefs = { level: 'MISTAKE', structural: 5, dynamic: 5 };
const countOf = (value: unknown) => ANALYSIS_SIMILAR_COUNTS.find((count) => count === value) ?? 5;

/** For which moves "Analyze" finds similar positions, and how many; remembered, also across sign-out (PO-DEC-17). */
export const similarPrefsStore = createStore<SimilarPrefs>({
  read: () => {
    const saved = JSON.parse(window.localStorage.getItem(SIMILAR_PREFS_KEY) ?? '{}') as Partial<SimilarPrefs>;
    return {
      level: saved.level === 'INACCURACY' || saved.level === 'BLUNDER' ? saved.level : 'MISTAKE',
      structural: countOf(saved.structural),
      dynamic: countOf(saved.dynamic),
    };
  },
  fallback: () => DEFAULT_SIMILAR_PREFS,
  persist: (value) => window.localStorage.setItem(SIMILAR_PREFS_KEY, JSON.stringify(value)),
});
