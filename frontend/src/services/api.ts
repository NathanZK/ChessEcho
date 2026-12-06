import { Chess } from 'chess.js';
import { Puzzle, AcceptableMove, type ColorFilter, type PuzzleTag, type PuzzleWeakness } from '@/types/puzzle';

import type { AnalyzedPly, GameAnalysisStatus } from '../utils/gameAnalysisFilters';
import type { EvaluationLossSeverity } from '../utils/severityNames';
import { DEMO_MESSAGE, isDemo } from '@/demo/demoMode';
import { DESKTOP_MODE } from '@/desktop/desktopMode';
export type { AnalyzedPly };

// The env values are compared in place, not through `isDemo` or `DESKTOP_MODE`, so the bundler drops the unused
// branch: the normal build ships no demo data, and the demo and the desktop build (same origin as the API) name no server.
const API_BASE_URL =
  process.env.NEXT_PUBLIC_API_URL ||
  (process.env.NEXT_PUBLIC_DEMO_MODE === 'true' || process.env.NEXT_PUBLIC_DESKTOP_MODE === 'true'
    ? '/api'
    : 'http://localhost:8080/api');
const SESSION_PROBE_TIMEOUT_MS = 8_000;

/**
 * Non-persistent session state. Session material is never written to
 * `localStorage`; the authoritative session lives in the `HttpOnly` cookie and
 * is reflected here only in memory for the current render.
 */
export type SessionState =
  | { status: 'loading' }
  | { status: 'authenticated'; userId?: string; devPrincipal?: boolean; email?: string }
  | { status: 'unauthenticated' }
  | { status: 'error' };

/** Why a sign-in or registration did not succeed, so the pages can say it in their own plain words. */
export type AuthFailureKind = 'validation' | 'conflict' | 'rate-limited' | 'server';

export type AuthResult =
  | { status: 'authenticated'; userId?: string; email?: string }
  | { status: 'unauthenticated'; error?: string }
  | { status: 'error'; error?: string; kind?: AuthFailureKind; field?: 'email' | 'password' };

const SESSION_ENDPOINTS = ['/me', '/login', '/register', '/logout'];
const unauthorizedListeners = new Set<() => void>();

/**
 * Calls [listener] whenever an API request answers 401. The session endpoints themselves are excluded: a 401 from
 * `GET /api/me` is a normal guest bootstrap and a 401 from login is a wrong password, not an ended session.
 */
export function onUnauthorizedResponse(listener: () => void): () => void {
  unauthorizedListeners.add(listener);
  return () => {
    unauthorizedListeners.delete(listener);
  };
}

/**
 * `fetch` for API calls: reports a 401 on a data request to [onUnauthorizedResponse] listeners. In the static demo
 * (#890) every request is answered in the page from recorded data instead (`src/demo/demoFetch.ts`).
 */
function apiFetch(input: string, init?: RequestInit): Promise<Response> {
  const sent = process.env.NEXT_PUBLIC_DEMO_MODE === 'true'
    ? import('@/demo/demoFetch').then(({ demoFetch }) => demoFetch(input, init))
    : fetch(input, init);
  return sent.then((response) => {
    if (response?.status === 401 && !SESSION_ENDPOINTS.some((path) => input.split('?')[0].endsWith(path))) {
      unauthorizedListeners.forEach((listener) => listener());
    }
    return response;
  });
}

/** Reads the readable double-submit CSRF token from the `XSRF-TOKEN` cookie. */
function csrfToken(): string {
  if (typeof document === 'undefined') return '';
  const match = document.cookie
    .split(';')
    .map((c) => c.trim())
    .find((c) => c.startsWith('XSRF-TOKEN='));
  return match ? decodeURIComponent(match.substring('XSRF-TOKEN='.length)) : '';
}

export interface AccountSummary {
  id: string;
  platform: string;
  username: string;
}

export class AccountAssociationError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | null,
    message: string
  ) {
    super(message);
    this.name = 'AccountAssociationError';
  }
}

function isAccountSummary(value: unknown): value is AccountSummary {
  if (typeof value !== 'object' || value === null) return false;
  const account = value as Record<string, unknown>;
  return (
    typeof account.id === 'string' &&
    account.id.length > 0 &&
    typeof account.platform === 'string' &&
    account.platform.length > 0 &&
    typeof account.username === 'string' &&
    account.username.length > 0
  );
}

export interface PracticalEvidenceResponse {
  scope: 'POSITION' | 'DECISION';
  decisionSan: string | null;
  candidateGames: number;
  eligibleGames: number;
  ineligibleGames: number;
  excludedGames: number;
  wins: number;
  draws: number;
  losses: number;
  sideCorroborationConflictGames: number;
  scoreRate: number | null;
  winRate?: number | null;
  comparatorMethod: string;
  comparatorScoreRate: number | null;
  confidenceMethod: string;
  confidenceLowerBound: number | null;
  confidenceUpperBound: number | null;
  confidenceState: 'INSUFFICIENT' | 'INCONCLUSIVE' | 'RANKING_ELIGIBLE';
  practicalAssessment: string | null;
  sampleFloor: number | null;
  meaningfulDifference: number | null;
  observationWindowDays: number | null;
  cohort: 'STANDARD_ALL_IMPORTED_TIME_CONTROLS';
  policyVersion: string;
  configurationState: string;
  rankingApplied: boolean;
}

function jsonHeaders(): HeadersInit {
  return {
    'Content-Type': 'application/json',
    'X-XSRF-TOKEN': csrfToken(),
  };
}

/**
 * Ensures the double-submit CSRF token cookie is present in the browser before state-changing mutations.
 * If absent (e.g. direct deep-link to /register or /login without prior session bootstrap),
 * it calls GET /api/me to seed the cookie from SessionAuthenticationFilter.
 * Throws an Error if initialization fails or if the token cannot be established.
 */
export async function ensureCsrfToken(): Promise<string> {
  const existing = csrfToken();
  if (existing) return existing;

  const session = await fetchCurrentSession();
  if (session.status === 'error') {
    throw new Error('Unable to initialize secure session. Please check your network connection.');
  }

  const token = csrfToken();
  if (!token) {
    throw new Error('CSRF security token could not be established. Please refresh the page.');
  }
  return token;
}

async function authenticate(path: '/register' | '/login', email: string, password: string): Promise<AuthResult> {
  try {
    try {
      await ensureCsrfToken();
    } catch (bootstrapErr) {
      return {
        status: 'error',
        error: bootstrapErr instanceof Error ? bootstrapErr.message : 'Unable to initialize secure session.',
      };
    }

    const response = await apiFetch(`${API_BASE_URL}${path}`, {
      method: 'POST',
      credentials: 'include',
      headers: jsonHeaders(),
      body: JSON.stringify({ email, password }),
    });
    const body = await response.json().catch(() => ({}));
    if (response.ok) {
      return { status: 'authenticated', userId: body?.userId, email: body?.email };
    }
    if (response.status === 401) {
      return { status: 'unauthenticated' };
    }
    // The server's own field wording is never shown; the pages say these in their own words.
    const details: string[] = Array.isArray(body?.details) ? body.details : [];
    const field = details.some((detail) => /^email\b/i.test(detail)) ? 'email' : 'password';
    if (response.status === 409 || body?.error === 'REGISTRATION_CONFLICT') {
      return { status: 'error', kind: 'conflict' };
    }
    if (response.status === 429 || body?.error === 'TOO_MANY_AUTH_ATTEMPTS') {
      return { status: 'error', kind: 'rate-limited' };
    }
    if (response.status === 400 || body?.error === 'VALIDATION_ERROR') {
      return { status: 'error', kind: 'validation', field };
    }
    return { status: 'error', kind: 'server', error: `Request failed: ${response.status}` };
  } catch {
    return { status: 'error', error: 'Unable to reach ChessProbe. Please try again.' };
  }
}

/** Registers a first-party local account without persisting credentials in the browser. */
export function register(email: string, password: string): Promise<AuthResult> {
  return authenticate('/register', email, password);
}

/** Signs in through the HttpOnly session-cookie flow without persisting credentials. */
export function login(email: string, password: string): Promise<AuthResult> {
  return authenticate('/login', email, password);
}

/**
 * Bootstraps the current session from `GET /api/me`. A `200` resolves to an
 * authenticated principal summary (no reusable credential), a `401` to
 * unauthenticated (missing/expired/revoked), and any other outcome to an error.
 */
export async function fetchCurrentSession(): Promise<SessionState> {
  // A hung backend must not leave the session 'loading' forever: the header shows no way to sign in until it settles.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SESSION_PROBE_TIMEOUT_MS);
  try {
    const response = await apiFetch(`${API_BASE_URL}/me`, { credentials: 'include', signal: controller.signal });
    if (response.ok) {
      const body = await response.json().catch(() => ({}));
      return {
        status: 'authenticated',
        userId: body?.userId,
        devPrincipal: body?.devPrincipal,
        email: typeof body?.email === 'string' ? body.email : undefined,
      };
    }
    // The desktop build has no guest: its backend always answers 200, so a 401 there is a fault, not a signed-out user.
    if (response.status === 401 && !DESKTOP_MODE) {
      return { status: 'unauthenticated' };
    }
    return { status: 'error' };
  } catch {
    return { status: 'error' };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Whether the desktop build's chess engine started, from `GET /api/desktop/status`: `available` is false with the
 * backend's reason in `message` (or null) when it did not. Null when the request fails or the body is not a status.
 */
export async function fetchDesktopEngineStatus(): Promise<{ available: boolean; message: string | null } | null> {
  try {
    const response = await apiFetch(`${API_BASE_URL}/desktop/status`, { credentials: 'include' });
    if (!response.ok) return null;
    const engine: unknown = (await response.json())?.engine;
    if (typeof engine !== 'object' || engine === null || !('available' in engine)) return null;
    if (typeof engine.available !== 'boolean') return null;
    const message = 'message' in engine && typeof engine.message === 'string' ? engine.message : null;
    return { available: engine.available, message };
  } catch {
    return null;
  }
}

/**
 * Signs the current session out via `POST /api/logout`, sending credentials and
 * the double-submit CSRF header. Network failures are swallowed so the caller can
 * always clear local state.
 */
export async function logout(): Promise<void> {
  try {
    await apiFetch(`${API_BASE_URL}/logout`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'X-XSRF-TOKEN': csrfToken() },
    });
  } catch {
    // Ignore: local state is cleared regardless of the network result.
  }
}

export async function fetchAccounts(): Promise<AccountSummary[]> {
  const response = await apiFetch(`${API_BASE_URL}/accounts`, { credentials: 'include' });
  if (!response.ok) throw new Error(`Failed to load accounts: ${response.status}`);
  const body: unknown = await response.json();
  if (!Array.isArray(body) || body.length > 1 || !body.every(isAccountSummary)) {
    throw new Error('Failed to load accounts: unexpected response body');
  }
  return body;
}

export async function associateAccount(platform: string, username: string): Promise<AccountSummary> {
  const response = await apiFetch(`${API_BASE_URL}/accounts`, {
    method: 'POST',
    credentials: 'include',
    headers: jsonHeaders(),
    body: JSON.stringify({ platform, username }),
  });
  const body: unknown = await response.json().catch(() => ({}));
  const code =
    typeof body === 'object' && body !== null && 'error' in body && typeof body.error === 'string'
      ? body.error
      : null;
  if (!response.ok) {
    throw new AccountAssociationError(
      response.status,
      code,
      code || `Failed to associate account: ${response.status}`
    );
  }
  if (!isAccountSummary(body)) {
    throw new Error('Failed to associate account: unexpected response body');
  }
  return body;
}

export class DisconnectAccountError extends Error {
  constructor(
    message: string,
    readonly status: number
  ) {
    super(message);
    this.name = 'DisconnectAccountError';
  }
}

export async function disconnectAccount(accountId: string): Promise<void> {
  const response = await apiFetch(
    `${API_BASE_URL}/accounts/${encodeURIComponent(accountId)}/connection`,
    {
      method: 'DELETE',
      credentials: 'include',
      headers: jsonHeaders(),
    }
  );
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new DisconnectAccountError(
      body?.error || `Failed to disconnect account: ${response.status}`,
      response.status
    );
  }
}

export interface ImportJobResponse {
  jobId: string;
  status: 'QUEUED' | 'PROCESSING' | 'COMPLETED' | 'FAILED';
  accountId?: string;
  platform?: string;
  username?: string;
  fromDate?: string | null;
  toDate?: string | null;
  timeControls?: string[];
  playerColor?: string;
  configurationState?: 'READY' | 'UNRESOLVED';
  /** The start found a running import and returned it; the dates and filters are its starter's. */
  adopted?: boolean;
}

export interface JobStatusResponse {
  jobId: string;
  status: 'QUEUED' | 'PROCESSING' | 'COMPLETED' | 'FAILED';
  gamesImported: number;
  gamesSkipped: number;
  gamesProcessed?: number;
  /** Games Chess.com returned for the chosen period and filters. */
  gamesFound?: number;
  errorMessage?: string | null;
  failureReason?: 'CHESS_COM_UNREACHABLE' | 'CHESS_COM_BUSY' | 'PLAYER_NOT_FOUND' | 'INTERRUPTED' | 'INTERNAL' | null;
  accountId?: string;
  platform?: string;
  username?: string;
  fromDate?: string | null;
  toDate?: string | null;
  timeControls?: string[];
  playerColor?: string;
  configurationState?: 'READY' | 'UNRESOLVED';
}

export interface AccountImportOptions {
  accountId: string;
  platform?: string;
  username?: string;
  timeControls: string[];
  playerColor: string;
  fromDate?: string;
  toDate?: string;
}

/** Authenticated import helper. The account UUID is the authoritative selector. */
export async function startAccountImportJob(options: AccountImportOptions): Promise<ImportJobResponse> {
  return startImportJob(
    options.username || '',
    options.platform || 'CHESS_COM',
    options.timeControls,
    options.playerColor,
    options.fromDate,
    options.toDate,
    options.accountId
  );
}



export interface WeaknessResponse {
  positionId: string;
  fen: string;
  timesReached: number;
  mistakeCount: number;
  mistakeRate: number;
  averageLoss: number;
  priority: number;
  bestMove?: string;
  acceptableMoves: Array<{ move: string; evalLoss: number }>;
  movesPlayed: Array<{ move: string; timesPlayed: number; averageLoss: number }>;
  gameUrls: string[];
  openingContext?: {
    eco: string;
    ecoUrl: string;
  } | null;
  evalCp?: number;
  lastSeenAt?: string;
  playerColor?: 'WHITE' | 'BLACK';
  /** Most severe band among the occurrences counted; drives the board colour. */
  headlineBand?: EvaluationLossSeverity | null;
  practicalEvidence?: PracticalEvidenceResponse | null;
  timeControlStats?: Record<string, TimeControlStats>;
  phaseStats?: Record<string, PhaseStats>;
}

export interface PhaseStats {
  timesReached: number;
  mistakeCount: number;
  mistakeRate: number;
  averageLoss: number;
}

export interface TimeControlStats {
  timesReached: number;
  mistakeCount: number;
  mistakeRate: number;
  averageLoss: number;
  eligibleGames?: number | null;
  wins?: number | null;
  draws?: number | null;
  losses?: number | null;
  scoreRate?: number | null;
}

export type LongDecisionTimeControl = 'BULLET' | 'BLITZ' | 'RAPID' | 'CLASSICAL';

export type DecisionSeverity = 'NO_CONCERN' | 'MINOR' | 'SIGNIFICANT' | 'CRITICAL' | 'UNKNOWN';

export interface LongDecisionOccurrence {
  id: string;
  gameId?: string;
  positionId: string;
  fen: string;
  playerColor: 'WHITE' | 'BLACK';
  plyNumber: number;
  movePlayed: string;
  decisionTimeMs: number;
  timeControl: LongDecisionTimeControl;
  platformGameId: string;
  playedAt: string | null;
  opponentUsername: string | null;
  chessComUrl?: string | null;
  severity: DecisionSeverity;
}

export interface LongDecisionPageResponse {
  content: LongDecisionOccurrence[];
  page: number;
  size: number;
  totalElements: number;
  totalPages: number;
  hasNext: boolean;
}

function isLongDecisionOccurrence(value: unknown): value is LongDecisionOccurrence {
  if (typeof value !== 'object' || value === null) return false;
  const occurrence = value as Record<string, unknown>;
  return (
    isUuid(occurrence.id) &&
    isUuid(occurrence.positionId) &&
    typeof occurrence.fen === 'string' &&
    (occurrence.playerColor === 'WHITE' || occurrence.playerColor === 'BLACK') &&
    Number.isSafeInteger(occurrence.plyNumber) &&
    (occurrence.plyNumber as number) > 0 &&
    typeof occurrence.movePlayed === 'string' &&
    Number.isSafeInteger(occurrence.decisionTimeMs) &&
    (occurrence.decisionTimeMs as number) >= 0 &&
    (occurrence.timeControl === 'BULLET' ||
      occurrence.timeControl === 'BLITZ' ||
      occurrence.timeControl === 'RAPID' ||
      occurrence.timeControl === 'CLASSICAL') &&
    typeof occurrence.platformGameId === 'string' &&
    (occurrence.playedAt === null || isProgressTimestamp(occurrence.playedAt)) &&
    (occurrence.opponentUsername === null || typeof occurrence.opponentUsername === 'string') &&
    (occurrence.chessComUrl === undefined ||
      occurrence.chessComUrl === null ||
      typeof occurrence.chessComUrl === 'string') &&
    (occurrence.severity === 'NO_CONCERN' ||
      occurrence.severity === 'MINOR' ||
      occurrence.severity === 'SIGNIFICANT' ||
      occurrence.severity === 'CRITICAL' ||
      occurrence.severity === 'UNKNOWN')
  );
}

function isLongDecisionPageResponse(value: unknown): value is LongDecisionPageResponse {
  if (typeof value !== 'object' || value === null) return false;
  const response = value as Record<string, unknown>;
  return (
    Array.isArray(response.content) &&
    response.content.every(isLongDecisionOccurrence) &&
    Number.isSafeInteger(response.page) &&
    (response.page as number) >= 0 &&
    Number.isSafeInteger(response.size) &&
    (response.size as number) >= 1 &&
    (response.size as number) <= 100 &&
    Number.isSafeInteger(response.totalElements) &&
    (response.totalElements as number) >= 0 &&
    Number.isSafeInteger(response.totalPages) &&
    (response.totalPages as number) >= 0 &&
    typeof response.hasNext === 'boolean'
  );
}

export async function fetchLongDecisions(
  accountId: string,
  filters: { minSeverity: 'MINOR' | 'SIGNIFICANT' | 'CRITICAL'; timeControl?: LongDecisionTimeControl },
  page: number = 0,
  size: number = 20
): Promise<LongDecisionPageResponse> {
  const params = new URLSearchParams({
    accountId,
    minSeverity: filters.minSeverity,
    page: String(page),
    size: String(size),
  });
  if (filters.timeControl) {
    params.set('timeControl', filters.timeControl);
  }
  const response = await apiFetch(`${API_BASE_URL}/positions/long-decisions?${params}`, {
    credentials: 'include',
  });
  if (!response.ok) {
    throw new Error(`Failed to load long decisions: ${response.status}`);
  }

  const body: unknown = await response.json().catch(() => null);
  if (!isLongDecisionPageResponse(body)) {
    throw new Error('Failed to load long decisions: unexpected response body');
  }
  return body;
}

export type ProgressIntervalState = 'NO_CHECKPOINT' | 'OPEN_AWAITING_EVIDENCE' | 'MEASURED_OPEN';

interface PositionProgressBaseline {
  occurredAt: string;
  mistakeRate: number;
  winRate: number;
  sourceEncounterCount: number;
}

interface PositionProgressPoint {
  checkpointId: string;
  occurredAt: string;
  mistakeRate: number;
  winRate: number;
  attempts: number;
  open: boolean;
}

export interface PositionProgressResponse {
  positionId: string;
  playerColor: 'WHITE' | 'BLACK';
  baseline: PositionProgressBaseline | null;
  points: PositionProgressPoint[];
  currentIntervalState: ProgressIntervalState;
  excludedUndatedEncounters: number;
  mistakeRateChange: number | null;
  winRateChange: number | null;
  assessment: string;
}

export type ProgressTrend = 'IMPROVING' | 'STEADY' | 'WORSE' | 'INSUFFICIENT_DATA';
type HeadlineBand = 'INACCURACY' | 'MISTAKE' | 'BLUNDER';

/** What a Progress row says about either a cluster weakness (#903) or an exact position (#904). Rates are percentages. */
export interface PracticeProgressSummary {
  rateBefore: number | null;
  rateNow: number | null;
  trend: ProgressTrend;
  gamesBefore: number;
  gamesAfter: number;
}

export interface ClusterProgressRow extends PracticeProgressSummary {
  clusterId: string;
  clusterType: 'DYNAMIC' | 'STRUCTURAL';
  rank: number;
  /** Null, with the rates, when no occurrence is analysed. */
  headlineBand: HeadlineBand | null;
  evaluatedOccurrences: number;
  unevaluatedOccurrences: number;
}

export interface PracticedPosition extends PracticeProgressSummary {
  positionId: string;
  playerColor: 'WHITE' | 'BLACK';
  fen: string;
  headlineBand: HeadlineBand;
}

/** One period of a cluster's graph; the rates are exclusive shares, null when nothing in the period is analysed. */
export interface ClusterProgressPoint {
  startedAt: string;
  inaccuracyRate: number | null;
  mistakeRate: number | null;
  blunderRate: number | null;
  playedWellRate: number | null;
  evaluatedOccurrences: number;
  games: number;
}

export interface ClusterProgressResponse {
  clusterId: string;
  baseline: ClusterProgressPoint | null;
  points: ClusterProgressPoint[];
  currentIntervalState: ProgressIntervalState;
  undatedExcluded: number;
}

export async function fetchClusterProgressRows(accountId: string): Promise<ClusterProgressRow[]> {
  const params = new URLSearchParams({ accountId });
  return fetchJsonArray<ClusterProgressRow>(`${API_BASE_URL}/progress/weaknesses?${params}`, 'weakness progress');
}

export async function fetchClusterProgress(clusterId: string, accountId: string): Promise<ClusterProgressResponse> {
  const params = new URLSearchParams({ accountId });
  const response = await apiFetch(`${API_BASE_URL}/progress/weaknesses/${encodeURIComponent(clusterId)}?${params}`, {
    credentials: 'include',
  });
  if (!response.ok) throw new Error(`Failed to load weakness progress: ${response.status}`);
  const body = (await response.json()) as ClusterProgressResponse | null;
  if (!body || !Array.isArray(body.points)) throw new Error('Failed to load weakness progress: unexpected response body');
  return body;
}

/** Every practised position, in the server's order. */
export async function fetchPracticedPositions(accountId: string): Promise<PracticedPosition[]> {
  const positions: PracticedPosition[] = [];
  // shortcut: reads every page before showing any; page the list on screen if accounts practise thousands of positions.
  for (let page = 0, hasNext = true; hasNext; page++) {
    const params = new URLSearchParams({ accountId, page: String(page), size: '100' });
    const response = await apiFetch(`${API_BASE_URL}/progress/positions?${params}`, { credentials: 'include' });
    if (!response.ok) throw new Error(`Failed to load position progress: ${response.status}`);
    const body = (await response.json()) as { positions?: PracticedPosition[]; hasNext?: boolean } | null;
    if (!body || !Array.isArray(body.positions)) {
      throw new Error('Failed to load position progress: unexpected response body');
    }
    positions.push(...body.positions);
    hasNext = body.hasNext === true;
  }
  return positions;
}

export type ContinuationMode = 'ENGINE';
export type ExplorationPlayMode = 'CHESSPROBE' | 'BOTH_SIDES' | 'CHALLENGE';

export type TerminationReason =
  | 'QUIET_STOP'
  | 'TERMINAL'
  | 'PV_EXHAUSTED'
  | 'PLY_LIMIT'
  | 'NODE_LIMIT'
  | 'TIMEOUT'
  | 'ENGINE_ERROR';

export interface ContinuationCandidate {
  move: string;
  resultingFen: string;
  providerType: string;
  evalCp?: number | null;
  evalLoss?: number | null;
  continuationMoves?: string[];
  continuationSanMoves?: string[];
  terminalFen?: string;
  pliesResolved?: number;
  isTerminal?: boolean;
  terminationReason?: TerminationReason;
}

export interface ContinuationResponse {
  fen: string;
  requestedMode: ContinuationMode;
  effectiveProvider: string;
  candidates: ContinuationCandidate[];
}

export interface MoveEvaluationResponse {
  fen: string;
  move: string;
  bestMove: string;
  bestEvalCp: number | null;
  evalCp: number | null;
  evalLoss: number;
  maxEvalLoss: number;
  threshold: number;
  acceptable: boolean;
}

export type PuzzleSchedulingEventType = 'SOLVED' | 'FAILED';

export interface PuzzleEventRequest {
  positionId: string;
  playerColor: 'WHITE' | 'BLACK';
  eventType: PuzzleSchedulingEventType;
  accountId: string;
  submissionId?: string;
  submittedMove?: string;
}

export class PuzzleSubmissionError extends Error {
  constructor(message: string, public readonly status: number) { super(message); }
}

export async function recordPuzzleEvent(request: PuzzleEventRequest): Promise<void> {
  const response = await apiFetch(`${API_BASE_URL}/puzzles/events`, {
    method: 'POST',
    credentials: 'include',
    headers: jsonHeaders(),
    body: JSON.stringify(request),
  });
  if (!response.ok) {
    throw new PuzzleSubmissionError(`Failed to record puzzle event: ${response.status}`, response.status);
  }
  if (request.submissionId) {
    const receipt: unknown = await response.json();
    if (typeof receipt !== 'object' || receipt === null || !('submissionId' in receipt) ||
      receipt.submissionId !== request.submissionId) {
      throw new Error('Invalid puzzle submission receipt');
    }
  }
}

export interface PuzzleAttemptCounts {
  solvedCount: number;
  failedCount: number;
  /** The fastest recorded solve; absent when no solve had a time. */
  bestSolvedMs?: number;
}

export async function fetchPuzzleAttemptCount(
  puzzleId: string,
  accountId: string,
  playerColor: 'WHITE' | 'BLACK',
): Promise<PuzzleAttemptCounts> {
  const params = new URLSearchParams({ accountId, playerColor });
  return readAttemptCounts(`${API_BASE_URL}/puzzles/${encodeURIComponent(puzzleId)}/attempt-count?${params}`);
}

/** The same counts for a position with no stored row, such as a typed-in one; move counters are ignored. */
export async function fetchAttemptCountByFen(fen: string, playerColor: 'WHITE' | 'BLACK'): Promise<PuzzleAttemptCounts> {
  return readAttemptCounts(`${API_BASE_URL}/puzzles/attempt-count?${new URLSearchParams({ fen, playerColor })}`);
}

async function readAttemptCounts(url: string): Promise<PuzzleAttemptCounts> {
  const response = await apiFetch(url, { credentials: 'include' });
  if (!response.ok) throw new Error(`Failed to load your attempts: ${response.status}`);
  const body: unknown = await response.json();
  if (typeof body !== 'object' || body === null || !('solvedCount' in body) || !('failedCount' in body) ||
    typeof body.solvedCount !== 'number' || !Number.isSafeInteger(body.solvedCount) || body.solvedCount < 0 ||
    typeof body.failedCount !== 'number' || !Number.isSafeInteger(body.failedCount) || body.failedCount < 0) {
    throw new Error('Invalid puzzle attempt counts');
  }
  const best = 'bestSolvedMs' in body && typeof body.bestSolvedMs === 'number' ? { bestSolvedMs: body.bestSolvedMs } : {};
  return { solvedCount: body.solvedCount, failedCount: body.failedCount, ...best };
}

export { toWhitePerspective } from '@/utils/chessMove';

export async function fetchPuzzleContinuation(
  fen: string,
  mode: ContinuationMode = 'ENGINE'
): Promise<ContinuationResponse | null> {
  if (!fen) return null;
  try {
    const url = `${API_BASE_URL}/puzzles/continuation?fen=${encodeURIComponent(fen)}&mode=${encodeURIComponent(mode)}`;
    const response = await apiFetch(url);
    if (!response.ok) return null;
    return withSanMoves(fen, await response.json());
  } catch {
    return null;
  }
}

/** The engine names candidates in coordinates ("g1f3"); everything that shows or compares a move reads SAN (F18). */
function withSanMoves(fen: string, response: ContinuationResponse): ContinuationResponse {
  if (!Array.isArray(response?.candidates)) return response;
  return { ...response, candidates: response.candidates.map((c) => ({ ...c, move: toSan(fen, c.move) })) };
}

function toSan(fen: string, move: string): string {
  const coordinates = /^([a-h][1-8])([a-h][1-8])([qrbn])?$/.exec(move);
  if (!coordinates) return move;
  try {
    const [, from, to, promotion] = coordinates;
    return new Chess(fen).move({ from, to, promotion }).san;
  } catch {
    return move;
  }
}

/**
 * The engine's verdict on [move] from [fen]; null when the service fails. In the demo a move with no recorded verdict
 * rejects with [DEMO_MESSAGE] instead, so the board says the full app is needed rather than offering a retry.
 */
export async function evaluateMove(
  fen: string,
  move: string
): Promise<MoveEvaluationResponse | null> {
  if (!fen || !move) return null;
  let response: Response;
  try {
    const url = `${API_BASE_URL}/puzzles/evaluate-move?fen=${encodeURIComponent(fen)}&move=${encodeURIComponent(move)}`;
    response = await apiFetch(url);
  } catch {
    return null;
  }
  if (isDemo && response.status === 501) throw new Error(DEMO_MESSAGE);
  if (!response.ok) return null;
  return await response.json().catch(() => null);
}


/**
 * Fetches [url] and returns its body as a JSON array, throwing on any load
 * failure so callers can distinguish a genuine failure from an empty success.
 *
 * A load failure is a non-2xx response, a network error (the underlying fetch
 * rejects, which propagates unchanged), an unparseable body, or a 2xx body that
 * is not the expected JSON array. This mirrors the throwing convention of
 * `startImportJob`/`pollJobStatus`; a successful empty result still resolves `[]`.
 */
async function fetchJsonArray<T>(url: string, resource: string, notFoundNamesError = false): Promise<T[]> {
  const response = await apiFetch(url, { credentials: 'include' });

  if (!response.ok) {
    const body = notFoundNamesError && response.status === 404 ? await response.json().catch(() => null) : null;
    throw new Error(body?.error ?? `Failed to load ${resource}: ${response.status}`);
  }

  const data = await response.json();
  if (!Array.isArray(data)) {
    throw new Error(`Failed to load ${resource}: unexpected response body`);
  }

  return data as T[];
}

/** The queue's filters; omitted means all. */
export interface PuzzleFilters {
  playerColor?: ColorFilter;
  clusterId?: string;
  clusterType?: PuzzleWeakness['clusterType'];
  /** A puzzle must carry every one. */
  tags?: PuzzleTag[];
  timeControl?: LongDecisionTimeControl;
  minMistakeCount?: number;
}

// shortcut: the whole queue in one page. The server builds it all for every request anyway; page it with
// X-Queue-Started-At if the response ever grows too large to send at once.
const WHOLE_QUEUE = 1_000_000;

/**
 * The practice queue of an account id or a guest's username, in practice order. A replaced `clusterId` rejects with
 * the message `CLUSTER_SUPERSEDED`.
 */
export async function fetchPuzzles(username: string, filters: PuzzleFilters = {}): Promise<Puzzle[]> {
  if (!username) return [];

  const params = new URLSearchParams(isUuid(username) ? { accountId: username } : { platform: 'CHESS_COM', username });
  params.set('playerColor', filters.playerColor ?? 'BOTH');
  if (filters.clusterId) params.set('clusterId', filters.clusterId);
  if (filters.clusterType) params.set('clusterType', filters.clusterType);
  for (const tag of filters.tags ?? []) params.append('tag', tag);
  if (filters.timeControl) params.set('timeControl', filters.timeControl);
  params.set('minMistakeCount', String(filters.minMistakeCount ?? 0));
  params.set('limit', String(WHOLE_QUEUE));
  params.set('page', '0');

  const data = await fetchJsonArray<Puzzle>(`${API_BASE_URL}/puzzles?${params}`, 'puzzles', true);

  return data.map((item, idx) => {
    const fenTurn = item.fen ? item.fen.split(' ')[1] : undefined;
    const playerColor: 'WHITE' | 'BLACK' =
      fenTurn === 'b' ? 'BLACK' : fenTurn === 'w' ? 'WHITE' : (item.playerColor === 'BLACK' ? 'BLACK' : 'WHITE');

    return {
      ...item,
      source: item.source || 'puzzle',
      positionId: item.positionId ?? item.puzzleId,
      playerColor,
      openingTitle: item.openingTitle || `Weakness Position #${idx + 1}`,
      evalCp: typeof item.evalCp === 'number' ? item.evalCp : undefined,
      gameUrls: item.gameUrls || [],
    };
  });
}

export async function fetchWeaknesses(
  username: string,
  platform: string = 'CHESS_COM',
  playerColor: string = 'BOTH',
  minEvalLoss: number = 0.8,
  minMistakeCount: number = 3,
  page: number = 0,
  size: number = 20,
  filters: OccurrenceFilters = {}
): Promise<WeaknessResponse[]> {
  if (!username) return [];

  const formattedColor = playerColor.toUpperCase();
  const selector = accountSelector(username, platform);
  const url = `${API_BASE_URL}/positions/weaknesses?${selector}&playerColor=${encodeURIComponent(formattedColor)}&minEvalLoss=${minEvalLoss}&minMistakeCount=${minMistakeCount}&page=${page}&size=${size}${occurrenceFilterQuery(filters)}`;

  return await fetchJsonArray<WeaknessResponse>(url, 'weaknesses');
}

/** Phase and speed the server narrows occurrences by; omitted means all. */
export interface OccurrenceFilters {
  phase?: 'OPENING' | 'MIDDLEGAME' | 'ENDGAME';
  timeControl?: LongDecisionTimeControl;
}

function accountSelector(accountIdOrUsername: string, platform: string = 'CHESS_COM'): string {
  return isUuid(accountIdOrUsername)
    ? `accountId=${encodeURIComponent(accountIdOrUsername)}`
    : `platform=${encodeURIComponent(platform.toUpperCase())}&username=${encodeURIComponent(accountIdOrUsername)}`;
}

function occurrenceFilterQuery({ phase, timeControl }: OccurrenceFilters): string {
  return `${phase ? `&phase=${phase}` : ''}${timeControl ? `&timeControl=${timeControl}` : ''}`;
}

/** One time a position was reached, as `GET /api/positions/{positionId}/occurrences` serves it (newest first). */
export interface PositionOccurrence {
  gameId: string;
  platformGameId: string;
  plyNumber: number;
  playedAt: string | null;
  movePlayed: string;
  evalLoss?: number | null;
  severity: EvaluationLossSeverity;
  phase?: string;
  timeControl?: string | null;
  gameAnalysed?: boolean;
}

/** Every occurrence for one position and colour, reading all pages so the list matches the card's count. */
export async function fetchPositionOccurrences(
  positionId: string,
  accountIdOrUsername: string,
  playerColor: 'WHITE' | 'BLACK',
  filters: OccurrenceFilters = {}
): Promise<PositionOccurrence[]> {
  const base = `${API_BASE_URL}/positions/${encodeURIComponent(positionId)}/occurrences?${accountSelector(accountIdOrUsername)}&playerColor=${playerColor}${occurrenceFilterQuery(filters)}&size=100`;
  const all: PositionOccurrence[] = [];
  for (let page = 0; ; page++) {
    const response = await apiFetch(`${base}&page=${page}`, { credentials: 'include' });
    if (!response.ok) throw new Error(`Failed to load occurrences: ${response.status}`);
    const body = await response.json().catch(() => null);
    if (!Array.isArray(body?.occurrences)) throw new Error('Failed to load occurrences: unexpected response body');
    all.push(...(body.occurrences as PositionOccurrence[]));
    if (body.hasNext !== true || body.occurrences.length === 0) return all;
  }
}

function isProgressTimestamp(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value) &&
    Number.isFinite(Date.parse(value))
  );
}

function isProgressRate(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100;
}

function isUuid(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function isProgressBaseline(value: unknown): value is PositionProgressBaseline {
  if (typeof value !== 'object' || value === null) return false;
  const baseline = value as Record<string, unknown>;
  return (
    isProgressTimestamp(baseline.occurredAt) &&
    isProgressRate(baseline.mistakeRate) &&
    isProgressRate(baseline.winRate) &&
    Number.isInteger(baseline.sourceEncounterCount) &&
    (baseline.sourceEncounterCount as number) > 0
  );
}

function isProgressPoint(value: unknown): value is PositionProgressPoint {
  if (typeof value !== 'object' || value === null) return false;
  const point = value as Record<string, unknown>;
  return (
    isUuid(point.checkpointId) &&
    isProgressTimestamp(point.occurredAt) &&
    isProgressRate(point.mistakeRate) &&
    isProgressRate(point.winRate) &&
    Number.isInteger(point.attempts) &&
    (point.attempts as number) > 0 &&
    typeof point.open === 'boolean'
  );
}

function isPositionProgressResponse(value: unknown): value is PositionProgressResponse {
  if (typeof value !== 'object' || value === null) return false;
  const progress = value as Record<string, unknown>;
  return (
    isUuid(progress.positionId) &&
    (progress.playerColor === 'WHITE' || progress.playerColor === 'BLACK') &&
    (progress.baseline === null || isProgressBaseline(progress.baseline)) &&
    Array.isArray(progress.points) &&
    progress.points.every(isProgressPoint) &&
    (progress.currentIntervalState === 'NO_CHECKPOINT' ||
      progress.currentIntervalState === 'OPEN_AWAITING_EVIDENCE' ||
      progress.currentIntervalState === 'MEASURED_OPEN') &&
    Number.isInteger(progress.excludedUndatedEncounters) &&
    (progress.excludedUndatedEncounters as number) >= 0 &&
    (progress.mistakeRateChange === null ||
      (typeof progress.mistakeRateChange === 'number' && Number.isFinite(progress.mistakeRateChange))) &&
    (progress.winRateChange === null ||
      (typeof progress.winRateChange === 'number' && Number.isFinite(progress.winRateChange))) &&
    typeof progress.assessment === 'string'
  );
}

export async function fetchPositionProgress(
  positionId: string,
  playerColor: 'WHITE' | 'BLACK',
  accountId: string | undefined,
  minEvalLoss: number,
): Promise<PositionProgressResponse> {
  const params = new URLSearchParams({ playerColor, minEvalLoss: String(minEvalLoss) });
  if (accountId) params.set('accountId', accountId);
  const url = `${API_BASE_URL}/positions/${encodeURIComponent(positionId)}/progress?${params}`;
  const response = await apiFetch(url, { credentials: 'include' });
  if (!response.ok) {
    throw new Error(`Failed to load position progress: ${response.status}`);
  }

  const body: unknown = await response.json();
  if (
    !isPositionProgressResponse(body) ||
    body.positionId !== positionId ||
    body.playerColor !== playerColor
  ) {
    throw new Error('Failed to load position progress: unexpected response body');
  }

  return body;
}

/** A refused import start, with the HTTP status and the server's error code. */
export class ImportStartError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | null,
    message: string
  ) {
    super(message);
    this.name = 'ImportStartError';
  }
}

export async function startImportJob(
  username: string,
  platform: string = 'CHESS_COM',
  timeControls: string[],
  playerColor: string,
  fromDate?: string,
  toDate?: string,
  accountId?: string
): Promise<ImportJobResponse> {
  const accountSelector = accountId || (isUuid(username) ? username : undefined);
  const snapshotUsername = accountId ? username : accountSelector ? '' : username;
  const body: Record<string, unknown> = {
    platform,
    timeControls: timeControls.map((tc) => tc.toUpperCase()),
    playerColor: playerColor.toUpperCase(),
    fromDate: fromDate?.trim() || undefined,
    toDate: toDate?.trim() || undefined,
  };
  if (accountSelector) {
    body.accountId = accountSelector;
    if (snapshotUsername.trim()) body.username = snapshotUsername;
  } else {
    body.username = username;
  }
  const response = await apiFetch(`${API_BASE_URL}/games/import`, {
    method: 'POST',
    credentials: 'include',
    headers: jsonHeaders(),
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    const errBody = await response.json().catch(() => ({}));
    let message = `Status ${response.status}`;
    if (Array.isArray(errBody.details) && errBody.details.length > 0) {
      message = errBody.details.join('\n');
    } else if (errBody.error) {
      message = errBody.error;
    }
    throw new ImportStartError(response.status, errBody.error ?? null, message);
  }

  return await response.json();
}

export interface SimilarityPreparation {
  state: 'NOT_STARTED' | 'RUNNING' | 'READY' | 'PARTLY_FAILED';
  preparedPositions: number;
  totalPositions: number;
}

export async function fetchSimilarityPreparation(
  selector: { accountId: string } | { username: string }
): Promise<SimilarityPreparation> {
  const response = await apiFetch(`${API_BASE_URL}/similarity/preparation?${new URLSearchParams(selector)}`, {
    credentials: 'include',
  });
  if (!response.ok) {
    throw new Error(`Failed to read similarity preparation: ${response.status}`);
  }
  return await response.json();
}

export async function pollJobStatus(jobId: string): Promise<JobStatusResponse> {
  const response = await apiFetch(`${API_BASE_URL}/jobs/${jobId}`, { credentials: 'include' });

  if (!response.ok) {
    throw new Error(`Failed to poll job status: ${response.status}`);
  }

  return await response.json();
}

export interface AccountAnalysis {
  state: 'NO_GAMES' | 'NOT_ANALYSED' | 'RUNNING' | 'STOPPED' | 'PARTLY_ANALYSED' | 'ANALYSED';
  positionsAnalysed?: number;
  positionsTotal?: number;
  newGamesSinceAnalysis?: number;
  /** Only on a guest's start. */
  accessToken?: string;
}

/** The account whose analysis is meant: an owned account's id when signed in, a username as a guest. */
export type AnalysisSelector = { accountId?: string; username?: string };

export class AnalysisError extends Error {
  constructor(readonly status: number) {
    super(`Analysis request failed: ${status}`);
  }
}

/** The header a guest's account and game analysis requests carry. */
const analysisTokenHeaders = (token?: string | null): Record<string, string> =>
  token ? { 'X-Analysis-Token': token } : {};

export async function fetchAnalysisStatus(selector: AnalysisSelector, token?: string | null): Promise<AccountAnalysis> {
  const query = new URLSearchParams(selector.accountId ? { accountId: selector.accountId } : { username: selector.username ?? '' });
  const response = await apiFetch(`${API_BASE_URL}/analysis/status?${query}`, {
    credentials: 'include',
    headers: analysisTokenHeaders(token),
  });
  if (!response.ok) throw new AnalysisError(response.status);
  return await response.json();
}

/** Starts the account's analysis, or joins the running one. */
export async function startAnalysis(selector: AnalysisSelector, token?: string | null): Promise<AccountAnalysis> {
  await ensureCsrfToken();
  const response = await apiFetch(`${API_BASE_URL}/analysis/start`, {
    method: 'POST',
    credentials: 'include',
    headers: { ...jsonHeaders(), ...analysisTokenHeaders(token) },
    body: JSON.stringify(selector),
  });
  if (!response.ok) throw new AnalysisError(response.status);
  return await response.json();
}

/** One answer to a position: a stored row is named by `positionId`, any other by `fen` plus `playerColor`. */
export interface TrainingAttemptPayload {
  attemptId: string;
  puzzleId: string;
  /** `STOPWATCH`, `COUNTDOWN` or, with no timer, `OFF`. */
  mode: string;
  elapsedMs?: number;
  allowedMs?: number;
  /** `SUBMITTED`, `EXPIRED` or `CANCELLED`; a cancelled attempt counts as neither solved nor failed. */
  outcome: string;
  solved: boolean;
  positionId?: string;
  fen?: string;
  playerColor?: 'WHITE' | 'BLACK';
  accountId?: string;
}

export async function submitTrainingAttempt(
  payload: TrainingAttemptPayload
): Promise<TrainingAttemptPayload & { recordedAt: string }> {
  const response = await apiFetch(`${API_BASE_URL}/puzzles/attempt`, {
    method: 'POST',
    credentials: 'include',
    headers: jsonHeaders(),
    body: JSON.stringify(payload),
  });

  if (!response.ok) {
    throw new PuzzleSubmissionError(`Failed to submit training attempt: ${response.statusText}`, response.status);
  }

  return await response.json();
}

export interface PrincipalVariationDto {
  rank: number;
  moves: string[];
  achievedDepth: number;
}

export interface SimilarPositionsResponse {
  queryFen: string;
  candidatesEvaluated: number;
  shortlistedCandidatesCount: number;
  engineCompletedCount: number;
  dynamicSimilarityApplied: boolean;
  fallbackReason: string | null;
  queryStatus: string | null;
  queryAchievedDepth: number;
  queryPrincipalVariations: PrincipalVariationDto[];
  /** Where a Dynamic search's query tokens came from; null for Structural or when the engine did not answer. */
  queryTokensSource?: 'STORED' | 'ENGINE' | null;
  /** How far the account's games were prepared when a Dynamic search read them; RUNNING means a partial answer. */
  preparationState?: SimilarityPreparation['state'] | null;
  preparedPositions?: number | null;
  totalPositions?: number | null;
  results: SimilarPositionResult[];
}

export interface SimilarPositionResult {
  rank: number;
  score: number;
  staticScore: number;
  dynamicScore: number;
  positionId: string;
  fen: string;
  canonicalFen: string;
  searchStatus: string | null;
  achievedDepth: number;
  principalVariations: PrincipalVariationDto[];
  occurrences: SimilarPositionOccurrenceDto[];
  /** Every time the account reached this position with this colour; `occurrences` may list fewer. */
  timesReached?: number;
}

export interface SimilarPositionOccurrenceDto {
  id: string;
  platformGameId: string;
  playedMove: string;
  plyNumber: number;
  playerColor: string;
  playedAt: string | null;
  opponentUsername: string | null;
  timeControl: string | null;
  gameResult: string | null;
  chessComUrl: string | null;
}

export async function fetchSimilarPositions(params: {
  fen: string;
  accountId?: string;
  username?: string;
  excludeGameId?: string;
  minScore?: number;
  limit?: number;
  depth?: number;
  multiPv?: number;
  mode?: 'STRUCTURAL' | 'DYNAMIC';
  alpha?: number;
  maxPositionsPerGame?: number;
  /** Structural only: list the searched position itself first when the account has played it. */
  includeQueryPosition?: boolean;
}): Promise<SimilarPositionsResponse> {
  const queryParams = new URLSearchParams();
  queryParams.set('fen', params.fen);
  if (params.accountId) queryParams.set('accountId', params.accountId);
  if (params.username) queryParams.set('username', params.username);
  if (params.excludeGameId) queryParams.set('excludeGameId', params.excludeGameId);
  if (params.minScore !== undefined) queryParams.set('minScore', params.minScore.toString());
  if (params.limit !== undefined) queryParams.set('limit', params.limit.toString());
  if (params.depth !== undefined) queryParams.set('depth', params.depth.toString());
  if (params.multiPv !== undefined) queryParams.set('multiPv', params.multiPv.toString());
  if (params.mode) queryParams.set('mode', params.mode);
  if (params.includeQueryPosition) queryParams.set('includeQueryPosition', 'true');
  if (params.alpha !== undefined) queryParams.set('alpha', params.alpha.toString());
  if (params.maxPositionsPerGame !== undefined) queryParams.set('maxPositionsPerGame', params.maxPositionsPerGame.toString());

  const response = await apiFetch(`${API_BASE_URL}/positions/similar?${queryParams.toString()}`, {
    credentials: 'include',
  });

  if (!response.ok) {
    const errBody = await response.json().catch(() => ({}));
    let message = `Status ${response.status}`;
    if (Array.isArray(errBody.details) && errBody.details.length > 0) {
      message = errBody.details.join('\n');
    } else if (errBody.error) {
      message = errBody.error;
    }
    throw new Error(message);
  }

  return await response.json();
}

export type ClusterType = 'STRUCTURAL' | 'DYNAMIC';

export interface RecurringDiscoveryRequest {
  accountId?: string;
  username?: string;
  clusterType?: ClusterType;
  /** Generate again clusters that already exist; without it a built type is reused. */
  rebuild?: boolean;
}

export type DiscoveryJobStatus = 'QUEUED' | 'PROCESSING' | 'COMPLETED' | 'FAILED' | 'CANCELLED';

export interface RecurringDiscoveryJobResponse {
  jobId: string;
  accountId: string;
  status: DiscoveryJobStatus;
  progressPercent: number;
  stage: string;
  errorMessage?: string | null;
  warningMessage?: string | null;
  createdAt: string;
  updatedAt: string;
  /** Returned only when a guest starts discovery; send it back to poll or cancel that job. */
  guestAccessToken?: string | null;
}

/** Header carrying a guest discovery job's access token (issue #832). */
export const DISCOVERY_JOB_TOKEN_HEADER = 'X-Discovery-Job-Token';

/** Error from a recurring discovery call, carrying the HTTP status and backend error code. */
export class DiscoveryApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string
  ) {
    super(message);
    this.name = 'DiscoveryApiError';
  }
}

const DISCOVERY_ERROR_MESSAGES: Record<number, string> = {
  401: 'You no longer have access to this discovery job.',
  403: 'You no longer have access to this discovery job.',
  404: 'This discovery job no longer exists.',
};

async function discoveryError(response: Response, fallback: string, conflictMessage: string): Promise<DiscoveryApiError> {
  const body = await response.json().catch(() => ({}));
  const code = typeof body.error === 'string' ? body.error : undefined;
  // Access/conflict codes get user-facing wording; validation errors keep the backend's explanation.
  const backendMessage =
    (Array.isArray(body.details) && typeof body.details[0] === 'string' ? body.details[0] : undefined) ??
    (typeof body.message === 'string' ? body.message : undefined) ??
    code;
  const message =
    response.status === 409
      ? conflictMessage
      : DISCOVERY_ERROR_MESSAGES[response.status] ?? backendMessage ?? fallback;
  return new DiscoveryApiError(message, response.status, code);
}

function discoveryJobTokenHeaders(guestAccessToken?: string | null): Record<string, string> {
  return guestAccessToken ? { [DISCOVERY_JOB_TOKEN_HEADER]: guestAccessToken } : {};
}

export interface RecurringWeaknessResponse {
  clusterId: string;
  clusterType: ClusterType;
  representativeFen: string;
  memberPositionCount: number;
  totalOccurrences: number;
  distinctGamesCount: number;
  mistakeCount: number;
  rates: { inaccuracy: number; mistake: number; blunder: number } | null;
  evaluatedOccurrences: number;
  unevaluatedOccurrences: number;
  evalLossDistribution: Record<string, number>;
  /** The four evaluated bands as percentages of evaluated occurrences; null when none is evaluated. */
  evalLossPercentages: Record<string, number> | null;
  meanMistakeLoss: number | null;
  criticality: EvaluationLossSeverity | null;
  timeControlDecisionStats: Array<{
    timeControl: string;
    occurrences: number;
    averageDecisionTimeMs: number;
    decisionSeverity: DecisionSeverity;
  }>;
  playablePositionCount: number;
  results: { wins: number; draws: number; losses: number; scoreRate: number | null };
  formatBreakdown: Record<string, number>;
}

export interface ClusterFreshnessResponse {
  built: boolean;
  completedAt: string | null;
  newAnalyzedGames: number | null;
}

const clusterSelector = (accountId?: string, username?: string) =>
  new URLSearchParams(accountId ? { accountId } : { username: username ?? '' });

export async function fetchClusterFreshness(accountId?: string, username?: string): Promise<ClusterFreshnessResponse> {
  const response = await apiFetch(`${API_BASE_URL}/weaknesses/recurring/freshness?${clusterSelector(accountId, username)}`, {
    credentials: 'include',
  });
  if (!response.ok) {
    throw new Error(`Failed to read cluster freshness: ${response.status}`);
  }
  return await response.json();
}

/** The account's running discovery job, or null when none is running (204). */
export async function fetchActiveDiscoveryJob(
  accountId?: string,
  username?: string,
  guestAccessToken?: string | null
): Promise<RecurringDiscoveryJobResponse | null> {
  const response = await apiFetch(`${API_BASE_URL}/weaknesses/recurring/jobs/active?${clusterSelector(accountId, username)}`, {
    credentials: 'include',
    headers: discoveryJobTokenHeaders(guestAccessToken),
  });
  if (!response.ok) {
    throw new Error(`Failed to read the running discovery job: ${response.status}`);
  }
  return response.status === 204 ? null : await response.json();
}

export async function triggerRecurringDiscovery(
  request: RecurringDiscoveryRequest
): Promise<RecurringDiscoveryJobResponse> {
  const response = await apiFetch(`${API_BASE_URL}/weaknesses/recurring/discover`, {
    method: 'POST',
    credentials: 'include',
    headers: jsonHeaders(),
    body: JSON.stringify(request),
  });

  if (!response.ok) {
    throw await discoveryError(
      response,
      `Failed to start discovery (${response.status}).`,
      'A discovery job is already running for this account. Try again when it finishes.'
    );
  }

  return await response.json();
}

export async function getRecurringDiscoveryJobStatus(
  jobId: string,
  guestAccessToken?: string | null
): Promise<RecurringDiscoveryJobResponse> {
  const response = await apiFetch(`${API_BASE_URL}/weaknesses/recurring/jobs/${encodeURIComponent(jobId)}`, {
    method: 'GET',
    credentials: 'include',
    headers: discoveryJobTokenHeaders(guestAccessToken),
  });

  if (!response.ok) {
    throw await discoveryError(
      response,
      `Failed to get discovery status (${response.status}).`,
      'This discovery job is in a conflicting state.'
    );
  }

  return await response.json();
}

export async function cancelRecurringDiscoveryJob(
  jobId: string,
  guestAccessToken?: string | null
): Promise<RecurringDiscoveryJobResponse> {
  const response = await apiFetch(
    `${API_BASE_URL}/weaknesses/recurring/jobs/${encodeURIComponent(jobId)}/cancel`,
    {
      method: 'POST',
      credentials: 'include',
      headers: { ...jsonHeaders(), ...discoveryJobTokenHeaders(guestAccessToken) },
    }
  );

  if (!response.ok) {
    throw await discoveryError(
      response,
      `Failed to cancel discovery (${response.status}).`,
      'This discovery job has already finished.'
    );
  }

  return await response.json();
}

export async function fetchRecurringWeaknesses(
  accountId?: string,
  username?: string,
  clusterType?: 'STRUCTURAL' | 'DYNAMIC'
): Promise<RecurringWeaknessResponse[]> {
  const queryParams = new URLSearchParams();
  if (accountId) queryParams.set('accountId', accountId);
  if (username) queryParams.set('username', username);
  if (clusterType) queryParams.set('clusterType', clusterType);
  const queryString = queryParams.toString() ? `?${queryParams.toString()}` : '';

  const response = await apiFetch(`${API_BASE_URL}/weaknesses/recurring${queryString}`, {
    method: 'GET',
    credentials: 'include',
  });

  if (!response || !response.ok) {
    const errBody = (await response?.json?.().catch(() => ({}))) || {};
    const message = errBody.error || errBody.message || `Failed to fetch recurring weaknesses: ${response?.status ?? 'network error'}`;
    throw new Error(message);
  }

  return await response.json();
}

export interface GameSummary {
  id: string;
  platformGameId: string;
  timeControl?: string | null;
  playedAt?: string | null;
  /** The account's own result: `WIN`, `LOSS`, `DRAW`, or null. */
  result?: string | null;
  whiteUsername: string;
  blackUsername: string;
  pgn?: string | null;
  analysisStatus?: GameAnalysisStatus;
  movesAnalysed?: number | null;
  movesTotal?: number | null;
  mistakeCount?: number | null;
  blunderCount?: number | null;
  openingName?: string | null;
  /** The game's length in plies. */
  moveCount?: number | null;
}

export interface GamePageResponse {
  content: GameSummary[];
  totalElements: number;
  totalPages: number;
  number: number;
  size: number;
}

export interface GameAnalysisResponse {
  gameId: string;
  whiteUsername: string;
  blackUsername: string;
  timeControl?: string | null;
  playedAt?: string | null;
  result?: string | null;
  analysisStatus: GameAnalysisStatus;
  movesAnalysed?: number;
  movesTotal?: number;
  /** The evaluated plies of both sides, in move order. */
  plies: AnalyzedPly[];
  /** Only on a guest's accepted start. */
  accessToken?: string;
}

export const GAMES_PAGE_SIZE = 50;

export async function fetchGames(params?: {
  username?: string;
  platform?: string;
  accountId?: string;
  page?: number;
  size?: number;
  /** A guest's analysis token: without it the list says nothing about analysis. */
  token?: string | null;
}): Promise<GamePageResponse> {
  const queryParams = new URLSearchParams();
  if (params?.username) queryParams.set('username', params.username);
  if (params?.platform) queryParams.set('platform', params.platform);
  if (params?.accountId) queryParams.set('accountId', params.accountId);
  if (params?.page !== undefined) queryParams.set('page', params.page.toString());
  if (params?.size !== undefined) queryParams.set('size', params.size.toString());
  queryParams.set('sort', 'playedAt,desc');

  const response = await apiFetch(`${API_BASE_URL}/games?${queryParams}`, {
    method: 'GET',
    credentials: 'include',
    headers: analysisTokenHeaders(params?.token),
  });

  if (!response.ok) {
    const errBody = (await response.json().catch(() => ({}))) || {};
    const message = errBody.error || errBody.message || `Failed to fetch games: ${response.status}`;
    throw new Error(message);
  }

  return await response.json();
}

/** The stored analysis of a game, without running the engine. */
export async function fetchGameAnalysis(gameId: string, token?: string | null): Promise<GameAnalysisResponse> {
  const response = await apiFetch(`${API_BASE_URL}/games/${encodeURIComponent(gameId)}/analysis`, {
    credentials: 'include',
    headers: analysisTokenHeaders(token),
  });
  if (!response.ok) throw new AnalysisError(response.status);
  return await response.json();
}

export interface GameAnalysisStart {
  analysis: GameAnalysisResponse;
  /** Set when the engine is busy (429): how long to wait before trying again. */
  retryAfterMs: number | null;
}

/** Starts or joins the game's analysis and returns at once. A guest names the account with `username`. */
export async function startGameAnalysis(gameId: string, username?: string, token?: string | null): Promise<GameAnalysisStart> {
  await ensureCsrfToken();
  const response = await apiFetch(`${API_BASE_URL}/games/${encodeURIComponent(gameId)}/analyze`, {
    method: 'POST',
    credentials: 'include',
    headers: { ...jsonHeaders(), ...analysisTokenHeaders(token) },
    body: username ? JSON.stringify({ username }) : undefined,
  });
  if (!response.ok && response.status !== 429) throw new AnalysisError(response.status);
  // The header is not readable across origins unless exposed; the server always asks for 5 seconds.
  const seconds = Number(response.headers?.get('Retry-After')) || 5;
  return { analysis: await response.json(), retryAfterMs: response.status === 429 ? seconds * 1000 : null };
}

export interface ClusterMemberPosition {
  positionId: string;
  fen: string;
  playerColor: 'WHITE' | 'BLACK';
  movePlayed: string;
  targetMove?: string | null;
  acceptableMoves?: AcceptableMove[] | null;
  evalLoss?: number | null;
  mistakeSeverity: 'NO_CONCERN' | 'INACCURACY' | 'MISTAKE' | 'BLUNDER' | 'UNEVALUATED';
  decisionTimeMs?: number | null;
  decisionSeverity: 'NO_CONCERN' | 'MINOR' | 'SIGNIFICANT' | 'CRITICAL' | 'UNKNOWN';
  timeControl?: string | null;
  gameId: string;
  platformGameId: string;
  plyNumber: number;
  moveNumber: number;
  occurrenceCount?: number;
  lastPlayedAt?: string | null;
  /** Most severe band among the evaluated occurrences; null when none is evaluated. */
  headlineBand?: EvaluationLossSeverity | null;
  occurrences?: PositionOccurrence[];
}

export interface ClusterMemberPositionsResponse {
  page: number;
  size: number;
  totalElements: number;
  totalPages: number;
  hasNext: boolean;
  positions: ClusterMemberPosition[];
}

export async function getClusterPositions(
  clusterId: string,
  params?: {
    page?: number;
    size?: number;
    playableOnly?: boolean;
    accountId?: string;
  }
): Promise<ClusterMemberPositionsResponse> {
  const queryParams = new URLSearchParams();
  if (params?.page !== undefined) queryParams.set('page', params.page.toString());
  if (params?.size !== undefined) queryParams.set('size', params.size.toString());
  if (params?.playableOnly !== undefined) queryParams.set('playableOnly', params.playableOnly.toString());
  if (params?.accountId) queryParams.set('accountId', params.accountId);
  const queryString = queryParams.toString() ? `?${queryParams.toString()}` : '';

  const response = await apiFetch(
    `${API_BASE_URL}/weaknesses/recurring/${encodeURIComponent(clusterId)}/positions${queryString}`,
    {
      method: 'GET',
      credentials: 'include',
    }
  );

  if (!response || !response.ok) {
    const errBody = (await response?.json?.().catch(() => ({}))) || {};
    const message =
      errBody.error ||
      errBody.message ||
      `Failed to fetch cluster positions: ${response?.status ?? 'network error'}`;
    throw new Error(message);
  }

  return await response.json();
}
