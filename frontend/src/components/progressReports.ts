/* Maps the two progress reads (exact position, cluster weakness) onto what the one progress dialog shows. */

import {
  chartMeasurements,
  POSITION_SERIES,
  type ChartMeasurement,
  type ChartSeries,
} from './PositionProgressChart';
import type {
  ClusterProgressPoint,
  ClusterProgressResponse,
  ClusterProgressRow,
  PositionProgressResponse,
  PracticeProgressSummary,
  ProgressIntervalState,
  ProgressTrend,
} from '../services/api';
import { EVALUATION_LOSS_LOWER_BOUNDS_PAWNS, EVALUATION_LOSS_NAMES } from '@/utils/severityNames';

interface NamedValue {
  name: string;
  value: string;
}

type Metric = NamedValue & { tone: string };

export interface ProgressReport {
  assessment: string;
  intervalNote: string | null;
  baseline: { countText: string; metrics: Metric[]; dateText: string } | null;
  /** What the baseline panel says when `baseline` is null. */
  noBaselineText: string;
  latest: { metrics: Metric[]; facts: NamedValue[]; dateText: string } | null;
  /** Null when nothing was left out for lack of a game date. */
  undatedNote: string | null;
  measurements: ChartMeasurement[];
  series: ChartSeries[];
  chartTitle: string;
  changes: Metric[];
}

export const TREND_WORDS: Record<ProgressTrend, string> = {
  IMPROVING: 'Improving',
  STEADY: 'Steady',
  WORSE: 'Worse',
  INSUFFICIENT_DATA: 'Too early to tell',
};

/** The band's rate then and now at [decimals] places, a whole value without ".0"; null when neither side has a rate. */
export function headlineText(
  band: keyof typeof EVALUATION_LOSS_NAMES,
  { rateBefore, rateNow }: PracticeProgressSummary,
  decimals: 0 | 1,
): string | null {
  if (rateBefore === null && rateNow === null) return null;
  const text = (rate: number | null) => (rate === null ? '—' : `${Number(rate.toFixed(decimals))}%`);
  return `${EVALUATION_LOSS_NAMES[band]} rate ${text(rateBefore)} → ${text(rateNow)}`;
}

export function weaknessTitle({ clusterType, rank }: ClusterProgressRow): string {
  return `${clusterType === 'DYNAMIC' ? 'Dynamic' : 'Structural'} weakness ${rank}`;
}

export function notAnalysedText({ evaluatedOccurrences, unevaluatedOccurrences }: ClusterProgressRow): string | null {
  if (unevaluatedOccurrences === 0) return null;
  return `${unevaluatedOccurrences} of ${evaluatedOccurrences + unevaluatedOccurrences} not analysed yet`;
}

const NO_BASELINE_TEXT = 'No dated baseline evidence yet.';
export const NO_DATED_GAMES_TEXT = 'No dated games to measure yet';

const NO_CHECKPOINT_NOTE = 'No solved puzzle checkpoint yet.';

const counted = (count: number, noun: string) => `${count} ${noun}${count === 1 ? '' : 's'}`;

function undatedNote(count: number, noun: string): string | null {
  return count > 0 ? `${counted(count, `undated ${noun}`)} excluded because game date is unavailable.` : null;
}

/** Why a weakness has no rate when no dated occurrence is left to analyse; null when it has some. */
export function noDatedGamesText({ evaluatedOccurrences, unevaluatedOccurrences }: ClusterProgressRow): string | null {
  return evaluatedOccurrences + unevaluatedOccurrences === 0 ? NO_DATED_GAMES_TEXT : null;
}

function intervalNote(state: ProgressIntervalState, awaiting: string): string | null {
  switch (state) {
    case 'NO_CHECKPOINT':
      return NO_CHECKPOINT_NOTE;
    case 'OPEN_AWAITING_EVIDENCE':
      return awaiting;
    case 'MEASURED_OPEN':
      return null;
  }
}

const dateOf = (instant: string) => new Date(instant).toLocaleDateString();
const oneDecimal = (rate: number) => `${Number(rate.toFixed(1))}%`;

function positionMetrics(
  { mistakeRate, winRate }: { mistakeRate: number; winRate: number },
  rateName: string,
): Metric[] {
  return [
    { name: rateName, value: oneDecimal(mistakeRate), tone: 'text-primary' },
    { name: 'Win rate', value: oneDecimal(winRate), tone: 'text-sky-400' },
  ];
}

function positionChange(name: string, value: number | null, better: 'lower' | 'higher'): Metric {
  let tone = 'text-on-surface';
  if (value !== null && value !== 0) tone = (value < 0) === (better === 'lower') ? 'text-primary' : 'text-rose-400';
  const text = value === null ? 'Not available yet' : `${value > 0 ? '+' : ''}${oneDecimal(value)}`;
  return { name, value: text, tone };
}

function positionBaseline(progress: PositionProgressResponse, rateName: string): ProgressReport['baseline'] {
  const first = progress.points[0];
  const baseline = progress.baseline ?? (first ? { ...first, sourceEncounterCount: first.attempts } : null);
  if (!baseline) return null;
  return {
    countText: `${baseline.sourceEncounterCount} dated encounters`,
    metrics: positionMetrics(baseline, rateName),
    dateText: `Dated through ${dateOf(baseline.occurredAt)}`,
  };
}

/** The rate counts moves losing at least [minEvalLoss]; it takes a band's name only at that band's lower bound. */
function positionRateName(minEvalLoss: number): string {
  const band = (['INACCURACY', 'BLUNDER'] as const).find((name) => EVALUATION_LOSS_LOWER_BOUNDS_PAWNS[name] === minEvalLoss);
  return `${EVALUATION_LOSS_NAMES[band ?? 'MISTAKE']} rate`;
}

export function positionReport(progress: PositionProgressResponse, minEvalLoss: number): ProgressReport {
  const rateName = positionRateName(minEvalLoss);
  const point = progress.points.at(-1);
  return {
    assessment: progress.assessment,
    intervalNote: intervalNote(progress.currentIntervalState, 'Waiting for a dated game after the latest solve.'),
    baseline: positionBaseline(progress, rateName),
    noBaselineText: NO_BASELINE_TEXT,
    latest: point
      ? {
          metrics: positionMetrics(point, rateName),
          facts: [
            { name: 'Attempts', value: `${point.attempts} ${point.attempts === 1 ? 'attempt' : 'attempts'}` },
            { name: 'Interval status', value: point.open ? 'Open interval' : 'Closed interval' },
          ],
          dateText: `Latest included game: ${dateOf(point.occurredAt)}`,
        }
      : null,
    undatedNote: undatedNote(progress.excludedUndatedEncounters, 'encounter'),
    measurements: chartMeasurements(progress),
    series: POSITION_SERIES.map((line) => (line.key === 'mistake-rate' ? { ...line, name: rateName } : line)),
    chartTitle: 'Position progress over time',
    changes: [
      positionChange(`${rateName.replace(' rate', '-rate')} change`, progress.mistakeRateChange, 'lower'),
      positionChange('Win-rate change', progress.winRateChange, 'higher'),
    ],
  };
}

// The Weakness Library's ramp, worst first.
const CLUSTER_SERIES = [
  { key: 'blunder-rate', name: `${EVALUATION_LOSS_NAMES.BLUNDER} rate`, color: '#fb7185', colorName: 'red', tone: 'text-rose-400', field: 'blunderRate' },
  { key: 'mistake-rate', name: `${EVALUATION_LOSS_NAMES.MISTAKE} rate`, color: '#fb923c', colorName: 'orange', tone: 'text-orange-400', field: 'mistakeRate' },
  { key: 'inaccuracy-rate', name: `${EVALUATION_LOSS_NAMES.INACCURACY} rate`, color: '#facc15', colorName: 'yellow', tone: 'text-yellow-400', field: 'inaccuracyRate' },
  { key: 'played-well-rate', name: 'Played well', color: '#34d399', colorName: 'green', tone: 'text-primary', field: 'playedWellRate' },
] as const;

// A period with nothing analysed has null rates and is not a measurement.
const isMeasured = (point: ClusterProgressPoint) => point.evaluatedOccurrences > 0;

function clusterMetrics(point: ClusterProgressPoint): Metric[] {
  return CLUSTER_SERIES.map(({ name, tone, field }) => ({ name, tone, value: `${Math.round(point[field] ?? 0)}%` }));
}

function clusterMeasurement(key: string, label: string, point: ClusterProgressPoint): ChartMeasurement {
  return {
    key,
    label,
    occurredAt: point.startedAt,
    // Weakness rates are written as whole percents (PO-DEC-23).
    values: Object.fromEntries(CLUSTER_SERIES.map((line) => [line.key, Math.round(point[line.field] ?? 0)])),
    count: point.evaluatedOccurrences,
    unit: 'analysed occurrence',
  };
}

/** The server sends no sentence for a weakness, so it is the row's own headline and trend. */
function clusterAssessment(row: ClusterProgressRow): string {
  const headline = row.headlineBand && headlineText(row.headlineBand, row, 0);
  if (!headline) return noDatedGamesText(row) ?? notAnalysedText(row) ?? TREND_WORDS[row.trend];
  return `${headline}. ${TREND_WORDS[row.trend]}.`;
}

export function clusterReport(progress: ClusterProgressResponse, row: ClusterProgressRow): ProgressReport {
  const baseline = progress.baseline && isMeasured(progress.baseline) ? progress.baseline : null;
  const intervals = progress.points
    .map((point, index) => ({ point, index }))
    .filter(({ point }) => isMeasured(point));
  const latest = intervals.at(-1);
  const isOpen = latest?.index === progress.points.length - 1;
  return {
    assessment: clusterAssessment(row),
    intervalNote: intervalNote(progress.currentIntervalState, 'Waiting for an analysed game after the latest solve.'),
    noBaselineText: progress.baseline ? 'The games before practising are not analysed yet.' : NO_BASELINE_TEXT,
    baseline: baseline && {
      countText: `${counted(baseline.evaluatedOccurrences, 'analysed occurrence')} in ${counted(baseline.games, 'game')}`,
      metrics: clusterMetrics(baseline),
      dateText: `Dated from ${dateOf(baseline.startedAt)}`,
    },
    latest: latest
      ? {
          metrics: clusterMetrics(latest.point),
          facts: [
            { name: 'Analysed occurrences', value: String(latest.point.evaluatedOccurrences) },
            { name: 'Games', value: String(latest.point.games) },
            { name: 'Interval status', value: isOpen ? 'Open interval' : 'Closed interval' },
          ],
          dateText: `Practised on ${dateOf(latest.point.startedAt)}`,
        }
      : null,
    undatedNote: undatedNote(progress.undatedExcluded, 'occurrence'),
    measurements: [
      ...(baseline ? [clusterMeasurement('baseline', 'Historical baseline', baseline)] : []),
      // Every interval is after practice, so none stands in for a missing baseline.
      ...intervals.map(({ point }, measured) =>
        clusterMeasurement(`interval-${measured + 1}`, `Interval ${measured + 1}`, point),
      ),
    ],
    series: [...CLUSTER_SERIES],
    chartTitle: 'Weakness progress over time',
    changes: [],
  };
}
