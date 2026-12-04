import type { Page } from '@playwright/test';
import { Chess } from 'chess.js';

export type NetworkFaultType = 'server_error_500' | 'malformed_json';

export interface RouteFaultConfig {
  fault?: NetworkFaultType;
  gate?: Promise<void>;
  failureCount?: number;
}

export interface MockOptions {
  authenticated?: boolean;
  accounts?: Array<{ id: string; platform: string; username: string }>;
  weaknesses?: Array<Record<string, unknown>>;
  puzzles?: Array<Record<string, unknown>>;
  recurringWeaknesses?: Array<Record<string, unknown>>;
  clusterPositions?: Array<Record<string, unknown>>;
  longDecisions?: Array<Record<string, unknown>>;
  similarPositions?: Array<Record<string, unknown>>;
  games?: Array<Record<string, unknown>>;
  gameAnalysis?: Record<string, unknown>;
  importConflict?: boolean;
  jobStatusSequence?: Array<Record<string, unknown>>;
  discoveryJob?: Record<string, unknown>;
  evaluateMoveFault?: RouteFaultConfig;
  continuationFault?: RouteFaultConfig;
  /** Moves (SAN) the evaluate-move mock treats as best, in addition to each puzzle's target. */
  extraBestMoves?: string[];
  /** Scripted `ContinuationResponse` per FEN; positions without a script use the generated candidates. */
  continuationByFen?: Record<string, Record<string, unknown>>;
  /** Attempt counts per puzzle id; puzzles not listed start at zero. */
  attemptCountsByPuzzle?: Record<string, { solvedCount: number; failedCount: number }>;
  /**
   * Cluster summaries for a recurring-weakness request, given its query parameters. Lets journeys model
   * the read-time filtering #886 adds; falls back to `recurringWeaknesses` filtered by cluster type.
   */
  recurringWeaknessResolver?: (query: URLSearchParams) => Array<Record<string, unknown>> | undefined;
  /** Member positions per cluster id; clusters not listed return `clusterPositions`. */
  clusterPositionsByCluster?: Record<string, Array<Record<string, unknown>>>;
  /** Faults or delays (via `gate`) for routes that journeys need in loading and error states. */
  routeFaults?: {
    recurringWeaknesses?: RouteFaultConfig;
    clusterPositions?: RouteFaultConfig;
    puzzles?: RouteFaultConfig;
    attemptCount?: RouteFaultConfig;
    puzzleEvents?: RouteFaultConfig;
  };
}

/** One page of `GET /api/positions/{id}/occurrences` (#901). */
export const occurrencePage = (occurrences: unknown[], page = 0, hasNext = false) => ({
  page, size: 100, totalElements: occurrences.length, totalPages: 1, hasNext, occurrences,
});

export const DEFAULT_MOCK_ACCOUNT = {
  id: '550e8400-e29b-41d4-a716-446655440010',
  platform: 'CHESS_COM',
  username: 'carlsen',
};

export const DEFAULT_MOCK_WEAKNESS = {
  positionId: 'pos-w-1',
  playerColor: 'BLACK',
  fen: 'rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2',
  timesReached: 12,
  mistakeCount: 4,
  mistakeRate: 33.3,
  averageLoss: 1.25,
  priority: 4.5,
  bestMove: 'Nc6',
  acceptableMoves: [{ move: 'Nf6', evalLoss: 0.1 }],
  movesPlayed: [
    { move: 'Bc5', timesPlayed: 3, averageLoss: 1.3 },
    { move: 'f5', timesPlayed: 1, averageLoss: 1.1 },
  ],
  gameUrls: ['https://www.chess.com/game/live/10001'],
  evalCp: 30,
};

export const DEFAULT_MOCK_PUZZLE = {
  puzzleId: 'puzzle-1',
  source: 'weakness',
  fen: 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3',
  playerColor: 'WHITE',
  targetMove: 'd4',
  mistakeMove: 'a3',
  blunderMove: 'h4',
  solutionLine: ['d4'],
  openingTitle: 'Ruy Lopez / Italian Game',
  acceptableMoves: [{ move: 'Bc4', evalLoss: 0.05 }],
  movesPlayed: [
    { move: 'h4', timesPlayed: 2, averageLoss: 2.1 },
  ],
  priority: 1.0,
  timesReached: 5,
  mistakeCount: 1,
  mistakeRate: 20.0,
  gameUrls: [],
  evalCp: 40,
};

export const DEFAULT_MOCK_LONG_DECISION = {
  id: '6ba7b810-9dad-11d1-80b4-00c04fd430c8',
  positionId: '6ba7b811-9dad-11d1-80b4-00c04fd430c8',
  fen: 'rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2',
  playerColor: 'BLACK' as const,
  plyNumber: 4,
  movePlayed: 'Nf6',
  decisionTimeMs: 15400,
  timeControl: 'RAPID' as const,
  platformGameId: 'chesscom-1001',
  gameId: 'game-long-1001',
  playedAt: '2026-11-01T12:00:00Z',
  opponentUsername: 'opp-grandmaster',
  chessComUrl: 'https://www.chess.com/game/live/1001',
  severity: 'CRITICAL' as const,
};

export const DEFAULT_MOCK_SIMILAR_POSITION = {
  rank: 1,
  score: 0.95,
  staticScore: 0.90,
  dynamicScore: 0.98,
  positionId: '6ba7b812-9dad-11d1-80b4-00c04fd430c8',
  fen: 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3',
  canonicalFen: 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3',
  searchStatus: 'COMPLETED',
  achievedDepth: 16,
  principalVariations: [],
  occurrences: [
    {
      id: 'occ-sim-1',
      gameId: 'game-sim-1',
      platformGameId: 'chesscom-sim-1',
      playedAt: '2026-11-01T12:00:00Z',
      plyNumber: 5,
      playedMove: 'Bb5',
      movePlayed: 'Bb5',
      playerColor: 'WHITE',
      opponentUsername: 'nakamura',
      timeControl: 'rapid',
      gameResult: 'win',
      chessComUrl: 'https://www.chess.com/game/live/101',
    },
  ],
};

export const DEFAULT_MOCK_GAME = {
  id: 'game-101',
  platformGameId: 'https://www.chess.com/game/live/101',
  timeControl: 'RAPID',
  playedAt: '2026-11-01T12:00:00Z',
  result: 'WIN',
  whiteUsername: 'carlsen',
  blackUsername: 'nakamura',
  pgn: '1. e4 e5 2. Nf3 Nc6 3. Bb5 a6',
};

export const DEFAULT_MOCK_GAME_ANALYSIS = {
  gameId: 'game-101',
  whiteUsername: 'carlsen',
  blackUsername: 'nakamura',
  timeControl: 'RAPID',
  playedAt: '2026-11-01T12:00:00Z',
  result: 'WIN',
  analysisStatus: 'ANALYZED',
  movesAnalysed: 6,
  movesTotal: 6,
  plies: [
    {
      plyNumber: 5,
      movePlayed: 'Bc4',
      playerColor: 'WHITE',
      preMoveFen: 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3',
      bestMove: 'Bb5',
      evalCp: 40,
      evalLoss: 1.25,
      weaknessSeverity: 'MISTAKE',
      decisionTimeMs: 12000,
      decisionSeverity: 'NO_CONCERN',
    },
  ],
};

export const DEFAULT_MOCK_RECURRING_WEAKNESS = {
  clusterId: 'cluster-uuid-1',
  clusterType: 'STRUCTURAL',
  representativeFen: 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3',
  memberPositionCount: 4,
  totalOccurrences: 18,
  distinctGamesCount: 14,
  mistakeCount: 10,
  rates: { inaccuracy: 0, mistake: 33.3, blunder: 22.2 },
  evaluatedOccurrences: 18,
  unevaluatedOccurrences: 0,
  evalLossDistribution: { NO_CONCERN: 8, MISTAKE: 6, BLUNDER: 4 },
  evalLossPercentages: { NO_CONCERN: 44.4, INACCURACY: 0, MISTAKE: 33.3, BLUNDER: 22.2 },
  meanMistakeLoss: 1.4,
  criticality: 'MISTAKE',
  timeControlDecisionStats: [],
  playablePositionCount: 4,
  results: { wins: 6, draws: 2, losses: 6, scoreRate: 50 },
  formatBreakdown: { RAPID: 10, BLITZ: 8 },
};

export const DEFAULT_MOCK_DYNAMIC_RECURRING_WEAKNESS = {
  ...DEFAULT_MOCK_RECURRING_WEAKNESS,
  clusterId: 'cluster-uuid-2',
  clusterType: 'DYNAMIC',
};

export const DEFAULT_MOCK_CLUSTER_POSITION = {
  positionId: 'pos-rec-1',
  fen: 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3',
  playerColor: 'WHITE',
  movePlayed: 'Bc4',
  targetMove: 'Bb5',
  acceptableMoves: [{ move: 'Bb5', evalLoss: 0.0 }],
  evalLoss: 0.85,
  mistakeSeverity: 'MISTAKE',
  decisionTimeMs: 3200,
  decisionSeverity: 'NO_CONCERN',
  timeControl: 'RAPID',
  gameId: 'game-rec-1',
  platformGameId: 'chesscom_rec_1',
  plyNumber: 5,
  moveNumber: 3,
};

export const BLACK_TO_MOVE_MOCK_PUZZLE = {
  puzzleId: 'puzzle-black-1',
  source: 'weakness',
  fen: 'rnbqkbnr/pp1ppppp/8/2p5/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2',
  playerColor: 'BLACK',
  targetMove: 'd6',
  mistakeMove: 'g6',
  blunderMove: 'a6',
  solutionLine: ['d6'],
  openingTitle: 'Sicilian Defense',
  acceptableMoves: [
    { move: 'Nc6', evalLoss: 0.02 },
    { move: 'e6', evalLoss: 0.08 },
  ],
  movesPlayed: [
    { move: 'a6', timesPlayed: 3, averageLoss: 1.4 },
  ],
  priority: 1.5,
  timesReached: 6,
  mistakeCount: 2,
  mistakeRate: 33.3,
  gameUrls: [],
  evalCp: -25,
};

export const DYNAMIC_EVAL_MOCK_PUZZLE = {
  puzzleId: 'puzzle-eval-1',
  source: 'weakness',
  fen: 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3',
  playerColor: 'WHITE',
  targetMove: '',
  mistakeMove: 'a3',
  blunderMove: 'h4',
  solutionLine: ['d4'],
  openingTitle: 'Dynamic Evaluation Practice',
  acceptableMoves: [],
  movesPlayed: [],
  priority: 1.0,
  timesReached: 1,
  mistakeCount: 0,
  mistakeRate: 0.0,
  gameUrls: [],
  evalCp: 40,
};

/** The `weakness` of a queue puzzle (`GET /api/puzzles`): the only puzzle of the most costly Structural weakness. */
export const DEFAULT_MOCK_PUZZLE_WEAKNESS = {
  clusterId: 'cluster-uuid-1',
  clusterType: 'STRUCTURAL',
  rank: 1,
  criticality: 'MISTAKE',
  puzzleCount: 1,
  indexInWeakness: 1,
};

export const WEAKNESS_BACKED_MOCK_PUZZLE = {
  ...DEFAULT_MOCK_PUZZLE,
  puzzleId: 'puzzle-weakness-1',
  source: 'weakness',
  openingTitle: 'Weakness Drill / Scotch Game',
};

export interface JourneyMockHandle {
  setAuthenticated: (val: boolean) => void;
  getPollCount: () => number;
  getDiscoveryPollCount: () => number;
  setEvaluateMoveFault: (fault?: RouteFaultConfig) => void;
  setContinuationFault: (fault?: RouteFaultConfig) => void;
}

async function applyRouteFault(
  route: import('@playwright/test').Route | JourneyRouteLike,
  faultConfig?: RouteFaultConfig
): Promise<boolean> {
  if (!faultConfig) return false;

  if (faultConfig.gate) {
    await faultConfig.gate;
  }

  if (faultConfig.fault) {
    if (faultConfig.failureCount !== undefined) {
      if (faultConfig.failureCount <= 0) {
        return false;
      }
      faultConfig.failureCount -= 1;
    }

    switch (faultConfig.fault) {
      case 'server_error_500':
        await route.fulfill({
          status: 500,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'Internal Server Error' }),
        });
        return true;
      case 'malformed_json':
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: '<<<NOT_JSON>>>',
        });
        return true;
    }
  }

  return false;
}

export interface JourneyRouteLike {
  request: () => {
    url: () => string;
    headers: () => Record<string, string>;
    postDataJSON: () => unknown;
  };
  fulfill: (response: {
    status?: number;
    contentType?: string;
    headers?: Record<string, string>;
    body?: string;
    json?: unknown;
  }) => Promise<void>;
}

export interface JourneyRoutablePage {
  context: () => {
    addCookies: (cookies: Array<{ name: string; value: string; domain?: string; path?: string }>) => Promise<unknown>;
  };
  route: (
    url: string | RegExp | ((url: URL) => boolean),
    handler: (route: import('@playwright/test').Route | JourneyRouteLike) => Promise<void> | void
  ) => Promise<unknown> | void;
}

const HYDRATION_WAIT_PATCHED = Symbol('journeyHydrationWaitPatched');

/**
 * Resolves once React has attached to the page's first control. The server already renders the default tab, so
 * without this a test can click before the page is interactive and the click is lost.
 */
async function waitForHydration(page: Page): Promise<void> {
  await page
    .waitForFunction(
      () => {
        const control = document.querySelector('header button, main button, main input, main a');
        return !control || Object.keys(control).some((key) => key.startsWith('__reactProps'));
      },
      null,
      { timeout: 5_000 }
    )
    .catch(() => undefined);
}

/** Makes every `page.goto` on a mocked page wait for hydration. */
function waitForHydrationAfterGoto(page: Page): void {
  const patchable = page as Page & { [HYDRATION_WAIT_PATCHED]?: boolean };
  if (patchable[HYDRATION_WAIT_PATCHED] || typeof page.goto !== 'function') return;
  patchable[HYDRATION_WAIT_PATCHED] = true;
  const goto = page.goto.bind(page);
  page.goto = (async (url: string, gotoOptions?: Parameters<Page['goto']>[1]) => {
    const response = await goto(url, gotoOptions);
    await waitForHydration(page);
    return response;
  }) as Page['goto'];
}

export async function setupJourneyApiMocks(
  page: Page | JourneyRoutablePage,
  options: MockOptions = {}
): Promise<JourneyMockHandle> {
  waitForHydrationAfterGoto(page as Page);
  const {
    authenticated = false,
    accounts = authenticated ? [DEFAULT_MOCK_ACCOUNT] : [],
    weaknesses = [DEFAULT_MOCK_WEAKNESS],
    puzzles = [DEFAULT_MOCK_PUZZLE],
    recurringWeaknesses = [],
    clusterPositions = [DEFAULT_MOCK_CLUSTER_POSITION],
    longDecisions = [DEFAULT_MOCK_LONG_DECISION],
    similarPositions = [DEFAULT_MOCK_SIMILAR_POSITION],
    games = [DEFAULT_MOCK_GAME],
    gameAnalysis = DEFAULT_MOCK_GAME_ANALYSIS,
    importConflict = false,
    jobStatusSequence,
    discoveryJob,
    evaluateMoveFault,
    continuationFault,
    extraBestMoves = [],
    continuationByFen = {},
    attemptCountsByPuzzle = {},
    recurringWeaknessResolver,
    clusterPositionsByCluster = {},
    routeFaults = {},
  } = options;
  const currentRouteFaults = {
    recurringWeaknesses: routeFaults.recurringWeaknesses ? { ...routeFaults.recurringWeaknesses } : undefined,
    clusterPositions: routeFaults.clusterPositions ? { ...routeFaults.clusterPositions } : undefined,
    puzzles: routeFaults.puzzles ? { ...routeFaults.puzzles } : undefined,
    attemptCount: routeFaults.attemptCount ? { ...routeFaults.attemptCount } : undefined,
    puzzleEvents: routeFaults.puzzleEvents ? { ...routeFaults.puzzleEvents } : undefined,
  };

  let currentAuthenticated = authenticated;
  const user = { userId: 'user-1', email: 'player@example.com' };
  let currentUser = { ...user };
  const currentAccounts = [...accounts];
  let currentEvaluateMoveFault = evaluateMoveFault ? { ...evaluateMoveFault } : undefined;
  let currentContinuationFault = continuationFault ? { ...continuationFault } : undefined;

  try {
    await page.context().addCookies([
      {
        name: 'XSRF-TOKEN',
        value: 'mock-csrf-token',
        domain: 'localhost',
        path: '/',
      },
    ]);
  } catch {
    // Context may already be initialized or handled
  }

  const checkCsrf = async (route: import('@playwright/test').Route | JourneyRouteLike): Promise<boolean> => {
    const token = route.request().headers()['x-xsrf-token'];
    if (token !== 'mock-csrf-token') {
      await route.fulfill({
        status: 403,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'CSRF_VALIDATION_FAILED' }),
      });
      return false;
    }
    return true;
  };

  const attemptCounts: Record<string, { solvedCount: number; failedCount: number; bestSolvedMs?: number | null; lastSolvedMs?: number | null }> =
    Object.fromEntries(Object.entries(attemptCountsByPuzzle).map(([id, c]) => [id, { ...c }]));
  const storedAttempts = new Set<string>();
  const countsFor = (id: string) => (attemptCounts[id] ??= { solvedCount: 0, failedCount: 0 });

  await page.route('**/api/me', async (route) => {
    if (currentAuthenticated) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(currentUser),
      });
    } else {
      await route.fulfill({
        status: 401,
        contentType: 'application/json',
        body: JSON.stringify({ message: 'Unauthorized' }),
      });
    }
  });

  await page.route('**/api/accounts', async (route) => {
    if ((route.request() as { method?: () => string }).method?.() === 'POST' && currentAuthenticated) {
      // Same shape as the real backend: 201 with the new account, 200 when it is already connected.
      const body = (route.request().postDataJSON() ?? {}) as { platform?: string; username?: string };
      const existing = currentAccounts.find((a) => a.username.toLowerCase() === (body.username ?? '').toLowerCase());
      const account = existing ?? { id: `mock-account-${currentAccounts.length + 1}`, platform: body.platform ?? 'CHESS_COM', username: body.username ?? '' };
      if (!existing) currentAccounts.push(account);
      await route.fulfill({ status: existing ? 200 : 201, contentType: 'application/json', body: JSON.stringify(account) });
      return;
    }
    if (!currentAuthenticated) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([]),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(currentAccounts),
    });
  });

  await page.route('**/api/register', async (route) => {
    if (!(await checkCsrf(route))) return;
    let data: { email?: string; password?: string } = {};
    try {
      data = route.request().postDataJSON() || {};
    } catch {
      // ignore
    }
    if (!data.email || !data.password || data.password.length < 8) {
      await route.fulfill({
        status: 400,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'Password must be at least 8 characters' }),
      });
      return;
    }
    currentAuthenticated = true;
    currentUser = { userId: user.userId, email: data.email };
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(currentUser),
    });
  });

  await page.route('**/api/login', async (route) => {
    if (!(await checkCsrf(route))) return;
    let data: { email?: string; password?: string } = {};
    try {
      data = route.request().postDataJSON() || {};
    } catch {
      // ignore
    }
    if (data.email === 'invalid@example.com' || data.password === 'wrongpass') {
      await route.fulfill({
        status: 401,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'Invalid email or password.' }),
      });
      return;
    }
    currentAuthenticated = true;
    currentUser = { userId: user.userId, email: data.email || user.email };
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(currentUser),
    });
  });

  await page.route('**/api/logout', async (route) => {
    if (!(await checkCsrf(route))) return;
    currentAuthenticated = false;
    await route.fulfill({
      status: 204,
    });
  });

  // Everything imported is analysed unless a journey says otherwise (flowchart 2.5; backend #897).
  await page.route('**/api/analysis/status*', (route) =>
    route.fulfill({ json: { state: 'ANALYSED', newGamesSinceAnalysis: 0 } })
  );
  await page.route('**/api/analysis/start', (route) =>
    route.fulfill({ status: 202, json: { state: 'RUNNING', positionsAnalysed: 0, positionsTotal: 0 } })
  );

  // Nothing left to prepare unless a journey says otherwise.
  await page.route('**/api/similarity/preparation*', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ state: 'READY', preparedPositions: 0, totalPositions: 0 }),
    })
  );

  await page.route('**/api/games/import', async (route) => {
    if (!(await checkCsrf(route))) return;
    if (importConflict) {
      await route.fulfill({
        status: 409,
        contentType: 'application/json',
        body: JSON.stringify({
          error: 'CONFLICT',
          details: ['Active import job already in progress for this account.'],
        }),
      });
      return;
    }
    let data: Record<string, unknown> = {};
    try {
      data = route.request().postDataJSON() || {};
    } catch {
      // ignore
    }
    if (currentAuthenticated && !data.accountId) {
      await route.fulfill({
        status: 400,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'MISSING_ACCOUNT_ID', details: ['Missing account identifier for authenticated import'] }),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        jobId: 'mock-import-job-1',
        status: 'QUEUED',
        gamesImported: 0,
        gamesSkipped: 0,
        platform: data.platform || 'CHESS_COM',
        username: data.username || 'carlsen',
        timeControls: data.timeControls || ['BLITZ', 'RAPID'],
        playerColor: data.playerColor || 'BOTH',
        fromDate: data.fromDate || null,
        toDate: data.toDate || null,
        configurationState: 'READY',
      }),
    });
  });

  let pollCount = 0;
  let pollIndex = 0;
  const defaultJobSequence = [
    {
      jobId: 'mock-import-job-1',
      status: 'PROCESSING',
      gamesImported: 5,
      gamesSkipped: 0,
    },
    {
      jobId: 'mock-import-job-1',
      status: 'COMPLETED',
      gamesImported: 12,
      gamesSkipped: 1,
    },
    {
      jobId: 'mock-import-job-1',
      status: 'COMPLETED',
      gamesImported: 12,
      gamesSkipped: 1,
    },
  ];
  const sequence = jobStatusSequence || defaultJobSequence;

  await page.route('**/api/jobs/*', async (route) => {
    pollCount++;
    const status = sequence[Math.min(pollIndex, sequence.length - 1)];
    pollIndex++;
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(status),
    });
  });

  await page.route('**/api/positions/weaknesses*', async (route) => {
    const url = new URL(route.request().url());
    const playerColor = url.searchParams.get('playerColor');
    let results = weaknesses;
    if (playerColor && playerColor !== 'BOTH') {
      results = weaknesses.filter(
        (w) => (w as { playerColor?: string }).playerColor === playerColor
      );
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(results),
    });
  });

  // #901: every time a position was played, one row per mocked game.
  await page.route('**/api/positions/*/occurrences*', async (route) => {
    const id = new URL(route.request().url()).pathname.split('/').at(-2);
    const weakness = weaknesses.find((w) => w.positionId === id);
    const urls = (weakness?.gameUrls ?? []) as string[];
    const rows = urls.map((url, i) => ({
      gameId: `game-${i}`, platformGameId: url, plyNumber: 4, playedAt: '2026-03-20T10:00:00Z',
      movePlayed: 'Bc5', evalLoss: 1.3, severity: 'MISTAKE', timeControl: 'rapid', gameAnalysed: false,
    }));
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(occurrencePage(rows)) });
  });

  await page.route('**/api/puzzles/evaluate-move*', async (route) => {
    if (await applyRouteFault(route, currentEvaluateMoveFault)) {
      return;
    }
    const url = new URL(route.request().url());
    const move = url.searchParams.get('move') || '';
    const fen = url.searchParams.get('fen') || '';
    const currentPuzzle = puzzles.find((p) => p.fen === fen) || puzzles[0];
    const target = (currentPuzzle?.targetMove as string) || 'd4';
    const isTarget =
      move.toLowerCase() === target.toLowerCase() ||
      move.toLowerCase() === 'nc6' ||
      move.toLowerCase() === 'd4' ||
      move.toLowerCase() === 'd6' ||
      move.toLowerCase() === 'bxf7+' ||
      move.toLowerCase() === 'kd4' ||
      extraBestMoves.some((m) => m.toLowerCase() === move.toLowerCase());

    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        fen,
        move,
        bestMove: isTarget ? move : target,
        bestEvalCp: 40,
        evalCp: isTarget ? 40 : -120,
        evalLoss: isTarget ? 0.0 : 1.6,
        maxEvalLoss: 2.0,
        threshold: 0.8,
        acceptable: isTarget,
      }),
    });
  });

  await page.route(/.*\/api\/puzzles\/.*continuation.*/, async (route) => {
    if (await applyRouteFault(route, currentContinuationFault)) {
      return;
    }
    const url = new URL(route.request().url());
    const fen = url.searchParams.get('fen') || '';
    const scripted = continuationByFen[fen];
    if (scripted) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(scripted) });
      return;
    }
    // Mirrors ContinuationResponse: up to three ranked ENGINE candidates in UCI, each with its resulting FEN.
    const preferred = ['d4', 'exd4', 'Nf6', 'Bc5'];
    const candidates: Array<Record<string, unknown>> = [];
    try {
      const legal = new Chess(fen).moves({ verbose: true });
      const ranked = [
        ...preferred.flatMap((san) => legal.filter((m) => m.san === san)),
        ...legal.filter((m) => !preferred.includes(m.san)),
      ].slice(0, 3);
      const evals = [45, 20, -10];
      // Forcing-line lengths differ per candidate so "moves left" can be walked: best is already quiet.
      const forcingPlies = [0, 2, 1];
      ranked.forEach((m, i) => {
        const line = new Chess(m.after);
        const uci: string[] = [];
        const san: string[] = [];
        for (let p = 0; p < (forcingPlies[i] ?? 0); p++) {
          const next = line.moves({ verbose: true });
          const pick = next.find((x) => x.san.includes('x') || x.san.includes('+')) ?? next[0];
          if (!pick) break;
          line.move(pick.san);
          uci.push(`${pick.from}${pick.to}${pick.promotion ?? ''}`);
          san.push(pick.san);
        }
        candidates.push({
          move: `${m.from}${m.to}${m.promotion ?? ''}`,
          resultingFen: m.after,
          providerType: 'ENGINE',
          evalCp: evals[i] ?? evals[evals.length - 1],
          evalLoss: (evals[0] - (evals[i] ?? evals[evals.length - 1])) / 100,
          continuationMoves: uci,
          continuationSanMoves: san,
          terminalFen: line.fen(),
          pliesResolved: san.length,
          isTerminal: line.isGameOver(),
          terminationReason: line.isGameOver() ? 'TERMINAL' : 'QUIET_STOP',
        });
      });
    } catch {
      // Invalid FEN: the real endpoint returns no candidates.
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        fen,
        requestedMode: url.searchParams.get('mode') || 'ENGINE',
        effectiveProvider: 'ENGINE',
        candidates,
      }),
    });
  });

  // By position id, or by FEN for a position with no stored row. Counts come from the attempts alone.
  await page.route(/\/api\/puzzles\/([^/?]+\/)?attempt-count(\?.*)?$/, async (route) => {
    if (await applyRouteFault(route, currentRouteFaults.attemptCount)) return;
    const url = new URL(route.request().url());
    const segments = url.pathname.split('/');
    const id = url.searchParams.get('fen') ?? decodeURIComponent(segments[segments.length - 2]);
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ bestSolvedMs: null, lastSolvedMs: null, ...countsFor(id) }),
    });
  });

  await page.route('**/api/puzzles/attempt', async (route) => {
    const data = route.request().postDataJSON() as {
      attemptId: string; positionId?: string; fen?: string; solved: boolean; outcome: string; elapsedMs?: number;
    };
    const solved = data.solved && data.outcome === 'SUBMITTED';
    // An attempt id is stored once, however often it is sent.
    if (!storedAttempts.has(data.attemptId)) {
      storedAttempts.add(data.attemptId);
      const counts = countsFor(data.positionId ?? data.fen ?? '');
      if (solved) {
        counts.solvedCount += 1;
        if (data.elapsedMs !== undefined) {
          counts.lastSolvedMs = data.elapsedMs;
          counts.bestSolvedMs = Math.min(counts.bestSolvedMs ?? data.elapsedMs, data.elapsedMs);
        }
      } else if (data.outcome !== 'CANCELLED') {
        counts.failedCount += 1;
      }
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ...data, solved, recordedAt: '2026-12-04T00:00:00Z' }),
    });
  });

  await page.route('**/api/puzzles/events', async (route) => {
    if (await applyRouteFault(route, currentRouteFaults.puzzleEvents)) return;
    let submissionId: string | undefined;
    try {
      submissionId = (route.request().postDataJSON() as { submissionId?: string })?.submissionId;
    } catch {
      // ignore
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, ...(submissionId ? { submissionId } : {}) }),
    });
  });

  // Match only the puzzle list endpoint, ignoring sub-resources like evaluate-move or attempt
  await page.route(/\/api\/puzzles(\?.*)?$/, async (route) => {
    if (await applyRouteFault(route, currentRouteFaults.puzzles)) return;
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(puzzles),
    });
  });

  // Decision timing endpoint
  await page.route('**/api/positions/long-decisions*', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        content: longDecisions,
        page: 0,
        size: 20,
        totalElements: longDecisions.length,
        totalPages: 1,
        hasNext: false,
      }),
    });
  });

  // Similar positions endpoint
  await page.route('**/api/positions/similar*', async (route) => {
    const url = new URL(route.request().url());
    const fen = url.searchParams.get('fen') || DEFAULT_MOCK_SIMILAR_POSITION.fen;
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        queryFen: fen,
        candidatesEvaluated: 10,
        shortlistedCandidatesCount: 5,
        engineCompletedCount: 5,
        dynamicSimilarityApplied: true,
        fallbackReason: null,
        queryStatus: 'COMPLETED',
        queryAchievedDepth: 16,
        queryPrincipalVariations: [],
        results: similarPositions,
      }),
    });
  });

  // Game analysis endpoints: the start, and the stored read that runs no engine (backend #889).
  await page.route('**/api/games/*/analysis', (route) => route.fulfill({ json: gameAnalysis }));
  await page.route('**/api/games/*/analyze', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(gameAnalysis),
    });
  });

  await page.route(/\/api\/games(\?.*)?$/, async (route) => {
    // A request for an owned account is answered only to a signed-in user, as the real backend does.
    if (!currentAuthenticated && new URL(route.request().url()).searchParams.has('accountId')) {
      await route.fulfill({
        status: 401,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'UNAUTHENTICATED', details: ['Authentication required'] }),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        content: games,
        totalElements: games.length,
        totalPages: 1,
        number: 0,
        size: 20,
      }),
    });
  });

  // Recurring discovery job endpoints
  let discoveryPollCount = 0;
  const defaultDiscoveryJob = {
    jobId: 'discovery-job-1',
    accountId: DEFAULT_MOCK_ACCOUNT.id,
    status: 'COMPLETED',
    progressPercent: 100,
    stage: 'COMPLETE',
    errorMessage: null,
    warningMessage: null,
    createdAt: '2026-11-09T00:00:00Z',
    updatedAt: '2026-11-09T00:01:00Z',
  };
  const activeDiscoveryJob = discoveryJob || defaultDiscoveryJob;

  await page.route('**/api/weaknesses/recurring/discover', async (route) => {
    if (discoveryJob && discoveryJob.status === 'FAILED') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(discoveryJob),
      });
      return;
    }
    await route.fulfill({
      status: 202,
      contentType: 'application/json',
      body: JSON.stringify({
        ...activeDiscoveryJob,
        status: 'PROCESSING',
        stage: 'CLUSTERING',
        progressPercent: 35,
      }),
    });
  });

  await page.route('**/api/weaknesses/recurring/jobs/*', async (route) => {
    discoveryPollCount++;
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(activeDiscoveryJob),
    });
  });

  await page.route('**/api/weaknesses/recurring/*/positions*', async (route) => {
    if (await applyRouteFault(route, currentRouteFaults.clusterPositions)) return;
    const clusterId = decodeURIComponent(new URL(route.request().url()).pathname.split('/').slice(-2)[0]);
    const memberPositions = clusterPositionsByCluster[clusterId] ?? clusterPositions;
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        page: 0,
        size: 100,
        totalElements: memberPositions.length,
        totalPages: 1,
        hasNext: false,
        positions: memberPositions,
      }),
    });
  });

  // Built whenever there is a list, with nothing newer and no build running, unless a journey says otherwise.
  await page.route('**/api/weaknesses/recurring/freshness*', async (route) => {
    const listed = recurringWeaknessResolver?.(new URLSearchParams()) ?? recurringWeaknesses;
    const built = listed.length > 0;
    await route.fulfill({ json: { built, completedAt: built ? '2026-11-09T00:00:00Z' : null, newAnalyzedGames: built ? 0 : null } });
  });
  await page.route('**/api/weaknesses/recurring/jobs/active*', (route) => route.fulfill({ status: 204, body: '' }));

  await page.route('**/api/weaknesses/recurring*', async (route) => {
    if (await applyRouteFault(route, currentRouteFaults.recurringWeaknesses)) return;
    const url = new URL(route.request().url());
    const clusterType = url.searchParams.get('clusterType');
    const resolved = recurringWeaknessResolver?.(url.searchParams);
    let results = resolved ?? recurringWeaknesses;
    if (clusterType && !resolved) {
      results = recurringWeaknesses.filter(
        (w) => (w as { clusterType?: string }).clusterType === clusterType
      );
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(results),
    });
  });

  return {
    setAuthenticated: (val: boolean) => {
      currentAuthenticated = val;
    },
    getPollCount: () => pollCount,
    getDiscoveryPollCount: () => discoveryPollCount,
    setEvaluateMoveFault: (fault?: RouteFaultConfig) => {
      currentEvaluateMoveFault = fault ? { ...fault } : undefined;
    },
    setContinuationFault: (fault?: RouteFaultConfig) => {
      currentContinuationFault = fault ? { ...fault } : undefined;
    },
  };
}

/** One scripted continuation candidate: its move and the forcing line that follows it, both in SAN. */
export interface ScriptedCandidate {
  san: string;
  evalCp: number;
  evalLoss: number;
  forcing?: string[];
}

/**
 * Builds a `ContinuationResponse` for [fen] as the engine provider returns it: candidate moves in UCI with
 * their resulting FEN, and each forcing line in both UCI and SAN. Use with `continuationByFen`.
 */
export function buildContinuationResponse(fen: string, candidates: ScriptedCandidate[]): Record<string, unknown> {
  const toUci = (m: { from: string; to: string; promotion?: string }) => `${m.from}${m.to}${m.promotion ?? ''}`;
  return {
    fen,
    requestedMode: 'ENGINE',
    effectiveProvider: 'ENGINE',
    candidates: candidates.map(({ san, evalCp, evalLoss, forcing = [] }) => {
      const game = new Chess(fen);
      const first = game.move(san);
      const resultingFen = game.fen();
      const forcingUci = forcing.map((s) => toUci(game.move(s)));
      return {
        move: toUci(first),
        resultingFen,
        providerType: 'ENGINE',
        evalCp,
        evalLoss,
        continuationMoves: forcingUci,
        continuationSanMoves: forcing,
        terminalFen: game.fen(),
        pliesResolved: forcing.length,
        isTerminal: game.isGameOver(),
        terminationReason: game.isGameOver() ? 'TERMINAL' : 'QUIET_STOP',
      };
    }),
  };
}
