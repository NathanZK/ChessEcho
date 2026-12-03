'use client';

import React from 'react';
import type { PositionProgressResponse } from '../services/api';

export interface ChartSeries {
  /** Also names the series' test ids. */
  key: string;
  name: string;
  color: string;
  colorName: string;
}

export interface ChartMeasurement {
  key: string;
  label: string;
  occurredAt: string;
  /** Percentage per series key. */
  values: Record<string, number>;
  count: number;
  /** What `count` counts, singular. */
  unit: string;
}

export const POSITION_SERIES: ChartSeries[] = [
  { key: 'mistake-rate', name: 'Mistake rate', color: '#34d399', colorName: 'green' },
  { key: 'win-rate', name: 'Win rate', color: '#38bdf8', colorName: 'blue' },
];

/** The measurement labels: the baseline first when there is one, then the intervals in order. */
function intervalLabel(hasBaseline: boolean, index: number): string {
  return hasBaseline || index > 0 ? `Interval ${index + 1}` : `Baseline · Interval ${index + 1}`;
}

export function chartMeasurements(progress: PositionProgressResponse): ChartMeasurement[] {
  const baseline = progress.baseline
    ? [{
        key: 'baseline',
        label: 'Historical baseline',
        occurredAt: progress.baseline.occurredAt,
        values: { 'mistake-rate': progress.baseline.mistakeRate, 'win-rate': progress.baseline.winRate },
        count: progress.baseline.sourceEncounterCount,
        unit: 'encounter',
      }]
    : [];
  const intervals = progress.points.map((point, index) => ({
    key: point.checkpointId,
    label: intervalLabel(progress.baseline !== null, index),
    occurredAt: point.occurredAt,
    values: { 'mistake-rate': point.mistakeRate, 'win-rate': point.winRate },
    count: point.attempts,
    unit: 'encounter',
  }));
  return [...baseline, ...intervals];
}

function countText(point: ChartMeasurement): string {
  return `${point.count} ${point.unit}${point.count === 1 ? '' : 's'}`;
}

function chartX(index: number, points: ChartMeasurement[]): number {
  if (points.length === 1) return 300;
  const first = Date.parse(points[0].occurredAt);
  const last = Date.parse(points[points.length - 1].occurredAt);
  if (first === last) return 42 + ((index / (points.length - 1)) * 516);
  return 42 + ((((Date.parse(points[index].occurredAt) - first) / (last - first))) * 516);
}

function chartY(rate: number): number {
  return 220 - ((rate / 100) * 180);
}

function seriesPoints(points: ChartMeasurement[], key: string): string {
  return points.map((point, index) => `${chartX(index, points)},${chartY(point.values[key])}`).join(' ');
}

export function ProgressChart({
  points,
  series = POSITION_SERIES,
  title = 'Position progress over time',
}: {
  points: ChartMeasurement[];
  series?: ChartSeries[];
  title?: string;
}) {
  return (
    <div
      data-testid="progress-chart"
      className="rounded-xl border border-outline-variant bg-surface-container-lowest p-3 sm:p-5 shadow-sm"
    >
      <div className="mb-3 flex flex-wrap gap-x-5 gap-y-2 text-caption">
        {series.map((line) => (
          <span key={line.key} className="flex items-center gap-2 font-semibold" style={{ color: line.color }}>
            <span className="h-2 w-2 rounded-full" style={{ backgroundColor: line.color }} />
            {line.name}
          </span>
        ))}
      </div>
      <svg
        viewBox="0 0 600 270"
        role="img"
        aria-label={title}
        aria-describedby="progress-chart-description"
        className="h-auto w-full"
        preserveAspectRatio="none"
      >
        <title>{title}</title>
        <desc>
          {series.map((line) => line.name).join(', ')} by measurement, shown as percentages from 0 to 100. The first
          point is the historical baseline when available, followed by measured intervals.
        </desc>
        {[0, 50, 100].map((rate) => {
          const y = chartY(rate);
          return (
            <g key={rate}>
              <line x1="42" y1={y} x2="558" y2={y} stroke="#2d333b" strokeDasharray="4 5" />
              <text x="34" y={y + 4} fill="#7e998c" fontSize="11" textAnchor="end" data-mono>
                {rate}%
              </text>
            </g>
          );
        })}
        {series.map((line) => (
          <polyline
            key={line.key}
            data-testid={`progress-series-${line.key}`}
            points={seriesPoints(points, line.key)}
            fill="none"
            stroke={line.color}
            strokeWidth="3"
            strokeLinejoin="round"
            strokeLinecap="round"
          />
        ))}
        {points.map((point, index) => (
          <g key={point.key}>
            {series.map((line) => (
              <circle
                key={line.key}
                data-testid={`progress-point-${line.key}`}
                cx={chartX(index, points)}
                cy={chartY(point.values[line.key])}
                r="4"
                fill={line.color}
              >
                <title>
                  {countText(point)}, {new Date(point.occurredAt).toLocaleDateString()}: {line.name.toLowerCase()}{' '}
                  {Math.round(point.values[line.key] * 10) / 10}%
                </title>
              </circle>
            ))}
          </g>
        ))}
        <text x="42" y="254" fill="#7e998c" fontSize="11" data-mono>
          {new Date(points[0].occurredAt).toLocaleDateString()}
        </text>
        {points.length > 1 && (
          <text x="558" y="254" fill="#7e998c" fontSize="11" textAnchor="end" data-mono>
            {new Date(points[points.length - 1].occurredAt).toLocaleDateString()}
          </text>
        )}
      </svg>
      <p className="mt-2 text-caption text-outline">Each label below corresponds to one point in the chart.</p>
      <ul
        className="mt-2 flex flex-wrap gap-2 text-caption text-on-surface-variant"
        aria-label="Progress measurements shown in chart"
      >
        {points.map((point) => (
          <li
            key={point.key}
            className="rounded-full border border-outline-variant bg-surface-container-low px-3 py-1"
            data-testid={`progress-interval-label-${point.key}`}
          >
            {point.label} · {countText(point)} · {new Date(point.occurredAt).toLocaleDateString()}
          </li>
        ))}
      </ul>
      <p id="progress-chart-description" className="sr-only">
        {series.map((line) => `${line.name} is ${line.colorName}`).join(' and ')}. The horizontal axis is the date of each
        measurement, and the vertical axis is percentage.
      </p>
    </div>
  );
}
