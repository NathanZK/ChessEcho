import type { DemoRecording } from './recording';

/** A recorded route, or one the demo answers itself. */
export type DemoRouteName = keyof DemoRecording | 'continuation' | 'attempt' | 'event';

interface DemoRoute {
  name: DemoRouteName;
  method: 'GET' | 'POST';
  path: RegExp;
  /** The query parameters that change the answer. The account, page size and sort never do in the demo. */
  params: string[];
}

const ID = '[^/]+';
const route = (name: DemoRouteName, method: DemoRoute['method'], path: string, params: string[] = []): DemoRoute => ({
  name,
  method,
  path: new RegExp(`^${path}$`),
  params,
});

const DEMO_ROUTES: DemoRoute[] = [
  route('me', 'GET', '/me'),
  route('accounts', 'GET', '/accounts'),
  route('analysisStatus', 'GET', '/analysis/status'),
  route('similarityPreparation', 'GET', '/similarity/preparation'),
  route('clusterFreshness', 'GET', '/weaknesses/recurring/freshness'),
  route('activeDiscoveryJob', 'GET', '/weaknesses/recurring/jobs/active'),
  route('recurringWeaknesses', 'GET', '/weaknesses/recurring', ['clusterType']),
  route('clusterPositions', 'GET', `/weaknesses/recurring/${ID}/positions`, ['page']),
  route('puzzles', 'GET', '/puzzles', ['playerColor', 'clusterId', 'clusterType', 'tag', 'timeControl', 'minMistakeCount']),
  route('games', 'GET', '/games', ['page', 'size']),
  route('gameAnalysis', 'GET', `/games/${ID}/analysis`),
  route('weaknesses', 'GET', '/positions/weaknesses', ['playerColor', 'minEvalLoss', 'minMistakeCount', 'page', 'phase', 'timeControl']),
  route('longDecisions', 'GET', '/positions/long-decisions', ['minSeverity', 'timeControl', 'page']),
  route('similar', 'GET', '/positions/similar', ['fen', 'mode', 'includeQueryPosition', 'excludeGameId']),
  route('occurrences', 'GET', `/positions/${ID}/occurrences`, ['playerColor', 'phase', 'timeControl', 'page']),
  route('positionProgress', 'GET', `/positions/${ID}/progress`, ['playerColor', 'minEvalLoss']),
  route('evaluateMove', 'GET', '/puzzles/evaluate-move', ['fen', 'move']),
  route('continuation', 'GET', '/puzzles/continuation'),
  route('attemptCountByFen', 'GET', '/puzzles/attempt-count', ['fen', 'playerColor']),
  route('attemptCountById', 'GET', `/puzzles/${ID}/attempt-count`, ['playerColor']),
  route('attempt', 'POST', '/puzzles/attempt'),
  route('event', 'POST', '/puzzles/events'),
  route('clusterProgressRows', 'GET', '/progress/weaknesses'),
  route('clusterProgress', 'GET', `/progress/weaknesses/${ID}`),
  route('practicedPositions', 'GET', '/progress/positions', ['page']),
];

/**
 * The route and recording key of an API request: its path below `/api` (ids decoded) and the parameters that change
 * the answer, in a fixed order. Null when the demo has no such route. The recorder keys what it records the same way.
 */
export function demoKey(url: string, method = 'GET'): { name: DemoRouteName; key: string } | null {
  const parsed = new URL(url, 'http://demo.invalid');
  const path = decodeURIComponent(parsed.pathname.replace(/^.*?\/api(?=\/)/, ''));
  const found = DEMO_ROUTES.find((candidate) => candidate.method === method.toUpperCase() && candidate.path.test(path));
  if (!found) return null;
  const query = found.params.flatMap((param) =>
    parsed.searchParams.getAll(param).sort().map((value) => `${param}=${value}`)
  );
  return { name: found.name, key: query.length ? `${path}?${query.join('&')}` : path };
}
