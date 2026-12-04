import {
  classifyEvaluationLoss,
  decisionSeverityName,
  evaluationLossName,
  EVALUATION_LOSS_LOWER_BOUNDS_PAWNS,
  type DecisionSeverityCategory,
} from './severityNames';

/** Where one game's analysis stands (backend `GameAnalysisStatus`). */
export type GameAnalysisStatus = 'NOT_ANALYZED' | 'WAITING' | 'IN_PROGRESS' | 'PARTLY_ANALYZED' | 'ANALYZED';

export const isGameAnalysisRunning = (status: GameAnalysisStatus | undefined) =>
  status === 'WAITING' || status === 'IN_PROGRESS';

export type { DecisionSeverityCategory };

export const DEFAULT_EVAL_LOSS_THRESHOLD: number = EVALUATION_LOSS_LOWER_BOUNDS_PAWNS.MISTAKE;
export const DEFAULT_TIMING_FILTERS: DecisionSeverityCategory[] = ['All'];

export interface AnalyzedPly {
  plyNumber: number;
  movePlayed: string;
  playerColor: 'WHITE' | 'BLACK';
  preMoveFen: string;
  decisionTimeMs?: number | null;
  decisionSeverity?: 'NO_CONCERN' | 'MINOR' | 'SIGNIFICANT' | 'CRITICAL' | 'UNKNOWN' | null;
  bestMove?: string | null;
  bestEvalCp?: number | null;
  evalCp?: number | null;
  evalLoss?: number | null;
  weaknessSeverity?: 'NO_CONCERN' | 'INACCURACY' | 'MISTAKE' | 'BLUNDER' | 'UNEVALUATED';
}

export function matchesDecisionTimingFilter(
  severity: string | null | undefined,
  selectedFilters: DecisionSeverityCategory[]
): boolean {
  if (selectedFilters.length === 0 || selectedFilters.includes('All')) {
    return true;
  }
  const normalized = severity?.toUpperCase();
  const name = decisionSeverityName(normalized);
  return selectedFilters.some((f) => {
    if (name !== null) return f === name;
    return f === 'None' && (normalized === 'NO_CONCERN' || normalized === 'UNKNOWN' || !normalized);
  });
}

export function matchesEvalLossThreshold(
  evalLoss: number | null | undefined,
  threshold: number
): boolean {
  if (evalLoss === null || evalLoss === undefined) return false;
  return evalLoss >= threshold;
}

export function filterQualifyingPlies(
  plies: AnalyzedPly[],
  evalLossThreshold: number,
  selectedTimingFilters: DecisionSeverityCategory[]
): AnalyzedPly[] {
  return plies.filter(
    (ply) =>
      matchesEvalLossThreshold(ply.evalLoss, evalLossThreshold) &&
      matchesDecisionTimingFilter(ply.decisionSeverity, selectedTimingFilters)
  );
}

export function toggleTimingCategory(
  current: DecisionSeverityCategory[],
  category: DecisionSeverityCategory
): DecisionSeverityCategory[] {
  if (category === 'All') {
    return ['All'];
  }
  const withoutAll = current.filter((c) => c !== 'All');
  if (withoutAll.includes(category)) {
    const updated = withoutAll.filter((c) => c !== category);
    return updated.length === 0 ? ['All'] : updated;
  } else {
    return [...withoutAll, category];
  }
}

export function formatEvaluation(evalCp?: number | null): string {
  if (evalCp === null || evalCp === undefined) return '-';
  const val = evalCp / 100.0;
  return val > 0 ? `+${val.toFixed(2)}` : val.toFixed(2);
}

export function isEngineMistake(
  ply: AnalyzedPly,
  threshold = DEFAULT_EVAL_LOSS_THRESHOLD
): boolean {
  if (ply.evalLoss === null || ply.evalLoss === undefined) return false;
  return ply.evalLoss >= threshold;
}

export function isTimingObservation(ply: AnalyzedPly): boolean {
  const sev = ply.decisionSeverity?.toUpperCase();
  return sev === 'MINOR' || sev === 'SIGNIFICANT' || sev === 'CRITICAL';
}

/** The account's side of a game: the player of that name, else White. */
export function userSide(
  players: { whiteUsername?: string | null; blackUsername?: string | null },
  username: string | undefined
): 'WHITE' | 'BLACK' {
  return username && players.blackUsername?.toLowerCase() === username.toLowerCase() ? 'BLACK' : 'WHITE';
}

/** The `limit` costliest moves at or above `minLoss` pawns, and how many qualified. */
export function costliestPlies(plies: AnalyzedPly[], minLoss: number, limit: number) {
  const qualifying = plies.filter((ply) => matchesEvalLossThreshold(ply.evalLoss, minLoss));
  const searched = [...qualifying].sort((a, b) => (b.evalLoss ?? 0) - (a.evalLoss ?? 0)).slice(0, limit);
  return { searched, qualifying: qualifying.length };
}

/** What an empty move list says; the verdicts on the game wait until every move is analysed. */
export function emptyListMessage(
  yourPlies: AnalyzedPly[],
  threshold: number,
  status: GameAnalysisStatus,
  timingFilters: DecisionSeverityCategory[]
): string {
  if (status !== 'ANALYZED') return 'No listed moves yet.';
  const lowest = EVALUATION_LOSS_LOWER_BOUNDS_PAWNS.INACCURACY;
  if (!yourPlies.some((ply) => matchesEvalLossThreshold(ply.evalLoss, lowest))) {
    return 'No inaccuracies, mistakes or blunders in this game.';
  }
  if (yourPlies.some((ply) => matchesEvalLossThreshold(ply.evalLoss, threshold)) && !timingFilters.includes('All')) {
    return 'No moves match these filters.';
  }
  return `No mistakes at ${threshold.toFixed(2)} pawns (${evaluationLossName(classifyEvaluationLoss(threshold))}).`;
}

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

/** The line a game card says about its analysis. */
export function gameCardStatus(game: {
  analysisStatus?: GameAnalysisStatus;
  movesAnalysed?: number | null;
  movesTotal?: number | null;
  mistakeCount?: number | null;
  blunderCount?: number | null;
}): string {
  const progress = `${game.movesAnalysed ?? 0} of ${game.movesTotal ?? 0} moves`;
  switch (game.analysisStatus) {
    case 'WAITING':
      return 'Waiting…';
    case 'IN_PROGRESS':
      return `Analysing… ${progress}`;
    case 'PARTLY_ANALYZED':
      return `Partly analysed · ${progress}`;
    case 'ANALYZED':
      return `${plural(game.mistakeCount ?? 0, 'mistake')} · ${plural(game.blunderCount ?? 0, 'blunder')}`;
    default:
      return 'Not analysed yet';
  }
}

/** The game and move a `#game-analysis?game=<id>&ply=<n>` address names. */
export function readGameLink(hash: string): { gameId: string; plyNumber: number | null } | null {
  const [tab, query] = hash.replace(/^#/, '').split('?');
  const params = new URLSearchParams(query);
  const gameId = params.get('game');
  if (tab !== 'game-analysis' || !gameId) return null;
  return { gameId, plyNumber: Number(params.get('ply')) || null };
}

export const gameLink = (gameId: string, plyNumber: number | null | undefined) =>
  `#game-analysis?${new URLSearchParams({ game: gameId, ...(plyNumber ? { ply: String(plyNumber) } : {}) })}`;

