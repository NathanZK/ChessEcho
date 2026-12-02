import { describe, expect, it } from 'vitest';
import {
  classifyEvaluationLoss,
  decisionSeverityLabel,
  decisionSeverityName,
  evaluationLossLabel,
  EVALUATION_LOSS_THRESHOLD_OPTIONS,
} from '@/utils/severityNames';

describe('severity names', () => {
  it('classifies a loss in pawns into the three bands, on the bound the higher band', () => {
    expect(classifyEvaluationLoss(0.29)).toBe('NO_CONCERN');
    expect(classifyEvaluationLoss(0.5)).toBe('INACCURACY');
    expect(classifyEvaluationLoss(0.9)).toBe('MISTAKE');
    expect(classifyEvaluationLoss(0.8)).toBe('MISTAKE');
    expect(classifyEvaluationLoss(1.5)).toBe('BLUNDER');
    expect(classifyEvaluationLoss(1.6)).toBe('BLUNDER');
  });

  it.each([null, undefined, NaN, Infinity, -0.1])('treats a missing or invalid loss (%s) as unevaluated', (loss) => {
    expect(classifyEvaluationLoss(loss)).toBe('UNEVALUATED');
  });

  it('labels evaluation-loss severities with the product names', () => {
    expect(evaluationLossLabel('INACCURACY')).toBe('Inaccuracy');
    expect(evaluationLossLabel('MISTAKE')).toBe('Mistake');
    expect(evaluationLossLabel('BLUNDER')).toBe('Blunder');
    expect(evaluationLossLabel('NO_CONCERN')).toBe('Played well');
    expect(evaluationLossLabel('UNEVALUATED')).toBe('Not analysed');
    expect(evaluationLossLabel(null)).toBe('Not analysed');
  });

  it('names timing severities Minor, Significant and Critical', () => {
    expect(decisionSeverityName('minor')).toBe('Minor');
    expect(decisionSeverityName('NO_CONCERN')).toBeNull();
    expect(decisionSeverityLabel('CRITICAL')).toBe('Critical');
    expect(decisionSeverityLabel('NO_CONCERN')).toBe('No concern');
    expect(decisionSeverityLabel('UNKNOWN')).toBe('Unclassified');
  });

  it('labels the filter thresholds that start a band with its name', () => {
    expect(EVALUATION_LOSS_THRESHOLD_OPTIONS.map((option) => option.label)).toEqual([
      'Threshold: 0.3 pawns (Inaccuracy)',
      'Threshold: 0.5 pawns',
      'Threshold: 0.8 pawns (Mistake)',
      'Threshold: 1.2 pawns',
      'Threshold: 1.5 pawns (Blunder)',
      'Threshold: 2.0 pawns',
    ]);
  });
});
