/*
 * The one place that spells loss and timing names (findings F79, F82). Pages, filters, badges and labels take
 * names and cut-offs from here, so "Mistake" or "Significant" is never written in a component.
 *
 * Values mirror the backend enums (EvaluationLossSeverity, DecisionSeverity) and policies (EvaluationLossPolicy,
 * DecisionTimingPolicy); src/__tests__/severityParity.test.ts fails when they drift.
 */

export const EVALUATION_LOSS_SEVERITIES = ['NO_CONCERN', 'INACCURACY', 'MISTAKE', 'BLUNDER', 'UNEVALUATED'] as const;
export const DECISION_SEVERITIES = ['NO_CONCERN', 'MINOR', 'SIGNIFICANT', 'CRITICAL', 'UNKNOWN'] as const;

/** Evaluation-loss lower bounds in pawns: a loss at or above a bound is that severity. */
export const EVALUATION_LOSS_LOWER_BOUNDS_PAWNS = { INACCURACY: 0.3, MISTAKE: 0.8, BLUNDER: 1.5 } as const;

/** Think time in seconds at which a move becomes Minor, Significant or Critical, per speed. */
export const DECISION_TIMING_THRESHOLDS_SECONDS = {
  BULLET: { MINOR: 5, SIGNIFICANT: 10, CRITICAL: 20 },
  BLITZ: { MINOR: 15, SIGNIFICANT: 30, CRITICAL: 60 },
  RAPID: { MINOR: 30, SIGNIFICANT: 60, CRITICAL: 120 },
  CLASSICAL: { MINOR: 60, SIGNIFICANT: 180, CRITICAL: 300 },
} as const;

export type EvaluationLossSeverity = (typeof EVALUATION_LOSS_SEVERITIES)[number];
export type DecisionSeverity = (typeof DECISION_SEVERITIES)[number];

export const EVALUATION_LOSS_NAMES = { INACCURACY: 'Inaccuracy', MISTAKE: 'Mistake', BLUNDER: 'Blunder' } as const;
export const DECISION_NAMES = { MINOR: 'Minor', SIGNIFICANT: 'Significant', CRITICAL: 'Critical' } as const;
/** Why a queue puzzle hurt: the tags of `GET /api/puzzles`. */
export const PUZZLE_TAG_NAMES = { LOSS: 'Loss weakness', DECISION_TIME: 'Decision timing weakness' } as const;

/** A timing filter: "All", one of the named bands, or "None" for moves with no timing concern. */
export type DecisionSeverityCategory = 'All' | (typeof DECISION_NAMES)[keyof typeof DECISION_NAMES] | 'None';

/** The name of a timing severity, or null for one that carries no band name (no concern, unknown, missing). */
export function decisionSeverityName(severity: string | null | undefined): (typeof DECISION_NAMES)[keyof typeof DECISION_NAMES] | null {
  return DECISION_NAMES[(severity ?? '').toUpperCase() as keyof typeof DECISION_NAMES] ?? null;
}

/** Display label of a timing severity as the Decision Timing cards show it. */
export function decisionSeverityLabel(severity: string | null | undefined): string {
  switch ((severity ?? '').toUpperCase()) {
    case 'NO_CONCERN':
      return 'No concern';
    case 'UNKNOWN':
      return 'Unclassified';
    default:
      return decisionSeverityName(severity) ?? 'Unclassified';
  }
}

/** The name of an evaluation-loss severity, or null for NO_CONCERN and UNEVALUATED. */
export function evaluationLossName(severity: EvaluationLossSeverity): (typeof EVALUATION_LOSS_NAMES)[keyof typeof EVALUATION_LOSS_NAMES] | null {
  return EVALUATION_LOSS_NAMES[severity as keyof typeof EVALUATION_LOSS_NAMES] ?? null;
}

/** The severity of a loss in pawns: a loss exactly on a bound is the higher severity; a missing loss is UNEVALUATED. */
export function classifyEvaluationLoss(lossPawns: number | null | undefined): EvaluationLossSeverity {
  if (lossPawns === null || lossPawns === undefined || !Number.isFinite(lossPawns) || lossPawns < 0) return 'UNEVALUATED';
  if (lossPawns >= EVALUATION_LOSS_LOWER_BOUNDS_PAWNS.BLUNDER) return 'BLUNDER';
  if (lossPawns >= EVALUATION_LOSS_LOWER_BOUNDS_PAWNS.MISTAKE) return 'MISTAKE';
  if (lossPawns >= EVALUATION_LOSS_LOWER_BOUNDS_PAWNS.INACCURACY) return 'INACCURACY';
  return 'NO_CONCERN';
}

/** Display label of an evaluation-loss severity: the band name, "Played well" or "Not analysed" (missing or unknown). */
export function evaluationLossLabel(severity: string | null | undefined): string {
  if (severity === 'NO_CONCERN') return 'Played well';
  return evaluationLossName(severity as EvaluationLossSeverity) ?? 'Not analysed';
}

/** Pawn-loss values the filters offer; the ones that start a band are labelled with its name. */
const EVALUATION_LOSS_THRESHOLD_VALUES = [0.3, 0.5, 0.8, 1.2, 1.5, 2.0];

/** The threshold choices of the evaluation-loss filters, e.g. "Threshold: 0.8 pawns (Mistake)". */
export const EVALUATION_LOSS_THRESHOLD_OPTIONS = EVALUATION_LOSS_THRESHOLD_VALUES.map((value) => {
  const band = (Object.keys(EVALUATION_LOSS_LOWER_BOUNDS_PAWNS) as (keyof typeof EVALUATION_LOSS_LOWER_BOUNDS_PAWNS)[]).find(
    (key) => EVALUATION_LOSS_LOWER_BOUNDS_PAWNS[key] === value
  );
  return { value, label: `Threshold: ${value.toFixed(1)} pawns${band ? ` (${EVALUATION_LOSS_NAMES[band]})` : ''}` };
});

/** The move levels similar positions can be found for at "Analyze", as My Games words them (F102). */
export const SIMILAR_LEVEL_LABELS = {
  INACCURACY: 'Inaccuracies and worse',
  MISTAKE: 'Mistakes and worse',
  BLUNDER: 'Blunders only',
} as const;
export type SimilarLevel = keyof typeof SIMILAR_LEVEL_LABELS;

/** The thinking-time chips of the game analysis page. */
export const GAME_TIMING_CATEGORIES: DecisionSeverityCategory[] = ['All', DECISION_NAMES.SIGNIFICANT, DECISION_NAMES.CRITICAL];
