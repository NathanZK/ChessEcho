import { AccountSummary, JobStatusResponse } from '../services/api';
import { soundService } from '../services/soundService';
import type { DecisionSeverityCategory } from './severityNames';
import { DEFAULT_EVAL_LOSS_THRESHOLD } from './gameAnalysisFilters';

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
  | 'game-analysis';

const TAB_KEY = 'chessprobe_active_tab';
const USERNAME_KEY = 'chessecho_username';
const ACCOUNT_KEY = 'chessecho_active_account';
const JOB_KEY = 'chessecho_active_job';
const SESSION_USER_KEY = 'chessecho_session_user';

const isTab = (value: string | null): value is TabValue =>
  value === 'puzzles' ||
  value === 'weaknesses' ||
  value === 'weakness-analysis' ||
  value === 'long-decisions' ||
  value === 'similar-positions' ||
  value === 'import' ||
  value === 'game-analysis';

const readHashTab = (): TabValue | null => {
  const hash = window.location.hash.replace('#', '');
  return isTab(hash) ? hash : null;
};

export const activeTabStore = createStore<TabValue>({
  read: () => {
    const hashTab = readHashTab();
    if (hashTab) return hashTab;
    const savedTab = window.localStorage.getItem(TAB_KEY);
    return isTab(savedTab) ? savedTab : 'puzzles';
  },
  fallback: () => 'puzzles',
  persist: (value) => window.localStorage.setItem(TAB_KEY, value),
  watch: (onExternalChange) => {
    const syncHash = () => {
      const hash = readHashTab();
      if (!hash) return;
      window.localStorage.setItem(TAB_KEY, hash);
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

export const activeJobStore = createStore<JobStatusResponse | null>({
  read: () => {
    const savedUser = window.localStorage.getItem(USERNAME_KEY);
    const savedAccount = window.localStorage.getItem(ACCOUNT_KEY);
    if (!savedUser && !savedAccount) {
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

const clearAccountScopedState = (clearUsername: boolean) => {
  activeAccountStore.set(undefined);
  activeJobStore.set(null);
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
      clearAccountScopedState(true);
    }
    return false;
  }

  if (previousUserId !== userId) {
    clearAccountScopedState(true);
  }
  window.localStorage.setItem(SESSION_USER_KEY, userId);
  return true;
};

export const clearAuthenticatedAccountState = () => {
  clearAccountScopedState(true);
};

export interface PuzzleSettings {
  colorFilter: 'BOTH' | 'WHITE' | 'BLACK';
  minEvalLoss: number;
  minMistakeCount: number;
  soundEnabled: boolean;
}

const DEFAULT_PUZZLE_SETTINGS: PuzzleSettings = {
  colorFilter: 'BOTH',
  minEvalLoss: DEFAULT_EVAL_LOSS_THRESHOLD,
  minMistakeCount: 3,
  soundEnabled: true,
};

export const puzzleSettingsStore = createStore<PuzzleSettings>({
  read: () => {
    const savedColor = window.localStorage.getItem('chessecho_puzzle_color_filter');
    const savedEvalLoss = window.localStorage.getItem('chessecho_min_eval_loss');
    const savedMistakes = window.localStorage.getItem('chessecho_min_mistake_count');
    return {
      colorFilter:
        savedColor === 'BOTH' || savedColor === 'WHITE' || savedColor === 'BLACK'
          ? savedColor
          : DEFAULT_PUZZLE_SETTINGS.colorFilter,
      minEvalLoss:
        savedEvalLoss && !isNaN(Number(savedEvalLoss))
          ? Number(savedEvalLoss)
          : DEFAULT_PUZZLE_SETTINGS.minEvalLoss,
      minMistakeCount:
        savedMistakes && !isNaN(Number(savedMistakes))
          ? Number(savedMistakes)
          : DEFAULT_PUZZLE_SETTINGS.minMistakeCount,
      soundEnabled: soundService.isSoundEnabled(),
    };
  },
  fallback: () => DEFAULT_PUZZLE_SETTINGS,
});

export interface GameAnalysisReturnSnapshot {
  gameId: string;
  plyNumber: number;
  evalLossThreshold: number;
  timingFilters: DecisionSeverityCategory[];
  expandedSections?: {
    structural?: boolean;
    dynamic?: boolean;
  };
}

const GAME_ANALYSIS_RETURN_KEY = 'chessecho_game_analysis_return';

export const gameAnalysisReturnStore = createStore<GameAnalysisReturnSnapshot | null>({
  read: () => {
    const raw = window.sessionStorage.getItem(GAME_ANALYSIS_RETURN_KEY);
    if (!raw) return null;
    try {
      return JSON.parse(raw);
    } catch {
      return null;
    }
  },
  fallback: () => null,
  persist: (value) => {
    if (value) {
      window.sessionStorage.setItem(GAME_ANALYSIS_RETURN_KEY, JSON.stringify(value));
    } else {
      window.sessionStorage.removeItem(GAME_ANALYSIS_RETURN_KEY);
    }
  },
});

export interface SimilaritySettings {
  alpha: number;
}

export const DEFAULT_SIMILARITY_ALPHA = 0.60;
const SIMILARITY_ALPHA_KEY = 'chessecho_similarity_alpha';

export const similaritySettingsStore = createStore<SimilaritySettings>({
  read: () => {
    const saved = window.localStorage.getItem(SIMILARITY_ALPHA_KEY);
    if (!saved) return { alpha: DEFAULT_SIMILARITY_ALPHA };
    const parsed = parseFloat(saved);
    if (Number.isFinite(parsed) && parsed >= 0.0 && parsed <= 1.0) {
      return { alpha: parsed };
    }
    return { alpha: DEFAULT_SIMILARITY_ALPHA };
  },
  fallback: () => ({ alpha: DEFAULT_SIMILARITY_ALPHA }),
  persist: (value) => {
    window.localStorage.setItem(SIMILARITY_ALPHA_KEY, value.alpha.toString());
  },
});

