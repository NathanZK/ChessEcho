// @ts-check
/** @type {import('@stryker-mutator/api/core').PartialStrykerOptions} */
const config = {
  packageManager: 'npm',
  reporters: ['html', 'clear-text', 'progress', 'json'],
  testRunner: 'vitest',
  coverageAnalysis: 'perTest',
  // Mutants on hook lines that run every render are covered by ~200+ UI tests. Mutant runs share the CI
  // runner's CPUs across workers, so they take more than the default 1.5x of the uncontended dry run.
  // The factor scales with that slowdown; real infinite loops are still stopped by Stryker's hit limit.
  timeoutFactor: 3,
  mutate: [
    'src/utils/urlUtils.ts',
    'src/utils/chessGame.ts',
    'src/utils/positionImport.ts',
    'src/utils/decisionTimingComparison.ts',
    'src/hooks/useLineExploration.ts',
  ],
  mutator: {
    excludedMutations: [
      'ArithmeticOperator',
      'ArrowFunction',
      'AssignmentOperator',
      'LogicalOperator',
      'MethodExpression',
      'ObjectLiteral',
      'OptionalChaining',
      'Regex',
      'StringLiteral',
      'UnaryOperator',
      'UpdateOperator',
    ],
  },
  thresholds: {
    high: 80,
    low: 60,
    break: null,
  },
  cleanTempDir: true,
};

export default config;
