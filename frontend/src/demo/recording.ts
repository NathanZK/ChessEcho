import type {
  AccountAnalysis,
  AccountSummary,
  ClusterFreshnessResponse,
  ClusterMemberPositionsResponse,
  ClusterProgressResponse,
  ClusterProgressRow,
  GameAnalysisResponse,
  GamePageResponse,
  LongDecisionPageResponse,
  MoveEvaluationResponse,
  PositionOccurrence,
  PositionProgressResponse,
  PracticedPosition,
  PuzzleAttemptCounts,
  RecurringDiscoveryJobResponse,
  RecurringWeaknessResponse,
  SimilarityPreparation,
  SimilarPositionsResponse,
  WeaknessResponse,
} from '@/services/api';
import type { Puzzle } from '@/types/puzzle';

/** [T] as recorded: read-only all the way down, so the data can be checked `as const` with its literal types. */
type Recorded<T> = T extends (infer E)[] ? readonly Recorded<E>[] : T extends object ? { readonly [K in keyof T]: Recorded<T[K]> } : T;

/**
 * The recorded answers of one route: `bodies[at[i]]` answers the request whose key is `keys[i]` (see `demoKey`).
 * Equal bodies are stored once. A `null` body is the API's `204 No Content`. Bodies may carry fields the frontend's
 * types do not name; the demo passes them on unread, as the API does.
 */
export interface RecordedRoute<T> {
  readonly keys: readonly string[];
  readonly at: readonly number[];
  readonly bodies: readonly Recorded<T>[];
}

/** `GET /api/puzzles` before `fetchPuzzles` fills in the fields the server may leave out. */
type RawPuzzle = Omit<Puzzle, 'openingTitle'> & { openingTitle?: string };

/** The attempt counts as the API sends them: no solve time is `null`. */
type RawAttemptCounts = Omit<PuzzleAttemptCounts, 'bestSolvedMs'> & { bestSolvedMs?: number | null };

/**
 * Every answer the static demo can give, recorded from the end-to-end stack by `frontend/demo/record.spec.ts`. Each
 * route's bodies are typed with the API's own response types, so `tsc` checks the recording against them.
 */
export interface DemoRecording {
  me: RecordedRoute<{ userId: string; email: string }>;
  accounts: RecordedRoute<AccountSummary[]>;
  analysisStatus: RecordedRoute<AccountAnalysis>;
  similarityPreparation: RecordedRoute<SimilarityPreparation>;
  clusterFreshness: RecordedRoute<ClusterFreshnessResponse>;
  activeDiscoveryJob: RecordedRoute<RecurringDiscoveryJobResponse | null>;
  recurringWeaknesses: RecordedRoute<RecurringWeaknessResponse[]>;
  clusterPositions: RecordedRoute<ClusterMemberPositionsResponse>;
  puzzles: RecordedRoute<RawPuzzle[]>;
  games: RecordedRoute<GamePageResponse>;
  gameAnalysis: RecordedRoute<GameAnalysisResponse>;
  weaknesses: RecordedRoute<WeaknessResponse[]>;
  occurrences: RecordedRoute<{ hasNext: boolean; occurrences: PositionOccurrence[] }>;
  longDecisions: RecordedRoute<LongDecisionPageResponse>;
  similar: RecordedRoute<SimilarPositionsResponse>;
  evaluateMove: RecordedRoute<MoveEvaluationResponse>;
  attemptCountById: RecordedRoute<RawAttemptCounts>;
  attemptCountByFen: RecordedRoute<RawAttemptCounts>;
  clusterProgressRows: RecordedRoute<ClusterProgressRow[]>;
  clusterProgress: RecordedRoute<ClusterProgressResponse>;
  practicedPositions: RecordedRoute<{ positions: PracticedPosition[]; hasNext: boolean }>;
  positionProgress: RecordedRoute<PositionProgressResponse>;
}
