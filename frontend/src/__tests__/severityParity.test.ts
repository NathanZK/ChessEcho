import { readFileSync } from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';

/*
 * The severity names and cut-offs the frontend defines (src/utils/severityNames.ts, finding F82) must match the
 * backend's enums exactly, so a value renamed or a cut-off changed on one side fails here instead of showing a
 * wrong label. It reads the Kotlin source: the enum entries of EvaluationLossSeverity and DecisionSeverity and the
 * THRESHOLD_* lower bounds in EvaluationLossPolicy (backend #898).
 *
 * EXPECTED TO FAIL until both sides exist: the backend enum is renamed under #898 and the frontend definition is
 * added under #851. `it.fails` passes while the test fails and reports a failure once it passes, which is the
 * signal to switch it to `it`.
 */

const BACKEND = path.resolve(__dirname, '../../../backend/src/main/kotlin/com/chessprobe');
const FRONTEND_DEFINITION = '../utils/severityNames';

function enumValues(file: string, name: string): string[] {
  const source = readFileSync(path.join(BACKEND, file), 'utf8');
  const body = new RegExp(`enum class ${name}\\s*\\{([^}]*)\\}`).exec(source)?.[1];
  if (!body) throw new Error(`enum ${name} not found in ${file}`);
  return body.split(',').map((entry) => entry.trim()).filter(Boolean);
}

function timingConstant(name: string): number {
  const source = readFileSync(path.join(BACKEND, 'service/DecisionTimingPolicy.kt'), 'utf8');
  const value = new RegExp(`const val ${name}\\s*=\\s*([0-9_]+)L`).exec(source)?.[1];
  if (!value) throw new Error(`${name} not found in DecisionTimingPolicy`);
  return Number(value.replace(/_/g, '')) / 1000;
}

function lowerBound(name: string): number {
  const source = readFileSync(path.join(BACKEND, 'service/EvaluationLossPolicy.kt'), 'utf8');
  const value = new RegExp(`const val ${name}\\s*=\\s*([0-9.]+)`).exec(source)?.[1];
  if (!value) throw new Error(`${name} not found in EvaluationLossPolicy`);
  return Number(value);
}

describe('frontend severity definitions match the backend', () => {
  it.fails('has the same evaluation-loss values, timing values and cut-offs', async () => {
    const frontend = await import(/* @vite-ignore */ FRONTEND_DEFINITION);

    expect(frontend.EVALUATION_LOSS_SEVERITIES).toEqual(enumValues('domain/EvaluationLossSeverity.kt', 'EvaluationLossSeverity'));
    expect(frontend.DECISION_SEVERITIES).toEqual(enumValues('domain/DecisionSeverity.kt', 'DecisionSeverity'));
    expect(frontend.EVALUATION_LOSS_LOWER_BOUNDS_PAWNS).toEqual({
      INACCURACY: lowerBound('THRESHOLD_INACCURACY'),
      MISTAKE: lowerBound('THRESHOLD_MISTAKE'),
      BLUNDER: lowerBound('THRESHOLD_BLUNDER'),
    });

    // Think-time thresholds in seconds per speed, shown on Decision Timing ("Rapid: Significant from 60 s").
    const timing = (speed: string) => ({
      MINOR: timingConstant(`${speed}_MINOR_MS`),
      SIGNIFICANT: timingConstant(`${speed}_SIGNIFICANT_MS`),
      CRITICAL: timingConstant(`${speed}_CRITICAL_MS`),
    });
    expect(frontend.DECISION_TIMING_THRESHOLDS_SECONDS).toEqual({
      BULLET: timing('BULLET'),
      BLITZ: timing('BLITZ'),
      RAPID: timing('RAPID'),
      CLASSICAL: timing('CLASSICAL'),
    });
  });
});
