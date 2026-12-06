# ChessProbe repository conventions

This document is the single source of truth for the small conventions that
repeatedly caused friction across recent product issues. It is intentionally
short: it records defaults, not a full repository policy.

## Default: ChessProbe is pre-deployment

ChessProbe is assumed to be **pre-deployment** unless an issue explicitly
states otherwise. "Pre-deployment" means there is no production install with
data that must be preserved across a schema change, so there is no deployed
migration history that implementations must treat as immutable.

An issue changes this default only by explicitly stating a deployment state,
for example a line such as:

```text
Deployment state: already deployed; treat existing migrations as immutable.
```

Planners and implementers should treat the absence of such a line as
confirmation that the pre-deployment default still applies; they should not
infer a deployed state from unrelated context.

## Migration convention while pre-deployment

While the pre-deployment default applies, schema evolution is folded into the
baseline migration (`backend/src/main/resources/db/migration/V1__baseline.sql`)
instead of being preserved as a synthetic, never-deployed version ladder
(for example, an unreleased `V2`/`V3`). `#80` (timed training) established
this pattern: schema changes needed for that feature were consolidated into
the baseline rather than added as a new versioned migration.

Once an issue's "Deployment state" line establishes that ChessProbe (or the
relevant environment) is deployed, this convention no longer applies for that
work: new schema changes must be added as new, additive, versioned Flyway
migrations, and the existing baseline must not be rewritten.

## Two database engines: every schema change goes into both baselines

The web application runs on PostgreSQL and the desktop build on SQLite (see
[`docs/architecture/desktop.md`](../architecture/desktop.md)). Their baselines are
`backend/src/main/resources/db/migration/V1__baseline.sql` and
`backend/src/main/resources/db/sqlite/V1__baseline.sql`.

- A schema change is made in both files in the same pull request. `BaselineParityTest` fails when the two
  differ in a table, a column or its nullability or default, a foreign key or its delete rule, a CHECK, a
  unique constraint, an index, or a trigger.
- Native SQL is written once, in a form both engines accept. Do not branch on the database product; if
  PostgreSQL needs syntax SQLite lacks, adapt SQLite in `SqliteCompatibility.kt`. Bind instants as parameters
  (or use `now()`), never `CURRENT_TIMESTAMP`, and cast only a bare parameter to `uuid`:
  `NativeSqlPortabilityTest` refuses the rest.
- Database-backed integration tests extend `AbstractIntegrationTest` and must pass under both
  `./gradlew test` (PostgreSQL) and `./gradlew sqliteTest` (SQLite). Tag a test `postgres-only` only when it
  observes PostgreSQL internals.
- The migration convention below applies to both baselines alike, with one difference: **from the first
  desktop release the files under `db/sqlite` are frozen**, because every installed copy validates them
  against its own database. From then on a schema change is a new, additive migration under `db/sqlite`,
  even while the PostgreSQL baseline is still rewritten in place. `BaselineParityTest` reads every migration
  of both engines, so the two still have to agree.

## Minimal issue contract and information layering

Product issues use the structure in
[`.github/ISSUE_TEMPLATE/product-issue.md`](../../.github/ISSUE_TEMPLATE/product-issue.md)
(with concrete before-and-after patterns in
[`issue-authoring-examples.md`](issue-authoring-examples.md)):
problem, goal, relevant failure modes, repository constraints, and observable
acceptance criteria.

To keep issues scanable and avoid redundant documentation, responsibilities are
layered across the workflow:

- **Issue:** Defines *what* and *why*—observable symptoms, desired outcome,
  concrete failure modes, repository constraints, and testable acceptance
  criteria. Does not prescribe detailed internal architecture or test step sequences.
- **Specification (`docs/staging/specs/`):** Defines technical contracts, component
  interactions, data models, schema changes, and error shapes before implementation.
- **Plan (`docs/staging/plans/`):** Decomposes work into executable TDD tasks,
  listing modified files, task sequencing, and targeted test commands.
- **Pull request (`.github/PULL_REQUEST_TEMPLATE.md`):** Summarizes what changed
  and provides independently reviewable verification evidence.

## Verification and review standards

Reviewers and agents follow shared verification standards rather than
re-specifying evidence doctrine in every issue:

### Evidence doctrine

- **Self-reports are not evidence:** An implementer's report of "passed" or "manually
  verified" is a claim. Independent review requires inspectable supporting evidence
  (test executions, command outputs, visual artifacts, or empirical measurements).
- **Behavioral testing:** Tests must exercise the intended behavior rather than
  merely asserting the implementation's own output or mocking away the unit under test.
- **Visual vs. interaction evidence:** Rendered UI changes require reviewable visual
  evidence from the running application (e.g. screenshots with sufficient surrounding
  context). Screenshots demonstrate visual appearance under captured conditions, not
  reachability or interaction. Interactive flows require reproducible interaction tests
  or explicit manual steps. Non-rendered work requires suitable non-visual evidence.
- **Attributable evidence:** Verification artifacts must be attributable to the
  reviewed revision and state, identifying any mocks, fixtures, or limitations.

### Risk-informed verification

Verification rigor should scale proportionately with the change's risk and failure modes:

- **Routine changes:** Verified with standard unit/component tests, linting, and type checking:
  - Backend validation: `./gradlew ktlintCheck`, `./gradlew detektMain detektTest`, and `./gradlew test` from `backend/`;
    also `./gradlew sqliteTest` when the change touches persistence.
  - Frontend validation: `npm run lint`, `npx tsc --noEmit`, `npm run test`, and `npm run build` from `frontend/`.
- **Rendered UI state:** Verified with running-app visual proof plus flow interaction coverage.
- **Concurrency & data integrity:** Multi-worker, database, or race-condition risks
  warrant targeted integration tests (e.g. PostgreSQL Testcontainers).
- **Consequential business logic:** High-consequence, algorithmically dense business rules,
  scoring formulas, or security boundaries may specify targeted mutation testing
  (via PIT or Stryker) to audit whether assertions detect plausible logic errors.
  When mutation testing is performed, surviving equivalent or benign mutants must be
  documented rather than forcing an arbitrary 100% kill score. Mutation testing is
  an opt-in, risk-driven tool, not a mandatory gate for routine changes.

## Backend static analysis (Detekt & ktlint)

Backend static analysis pairs ktlint (formatting and lexical style) with Detekt (type-resolved semantic defect detection, complexity metrics, and documentation alignment):

- **Toolchain & execution:** Detekt 1.23.7 runs with type resolution via `./gradlew detektMain detektTest` from `backend/`. Detekt tasks are wired into `./gradlew check` and CI's `backend-lint` job.
- **Formatting authority:** Formatting is solely ktlint's domain. `detekt-formatting` is strictly prohibited to prevent rule duplication and competing auto-formatters.
- **Enforced rule groups:**
  - *Group A (Correctness & Exceptions):* `AvoidReferentialEquality` (String referential equality), `CastNullableToNonNullableType`, `ElseCaseInsteadOfExhaustiveWhen`, `EqualsAlwaysReturnsTrueOrFalse`, `UnconditionalJumpStatementInLoop`, `MapGetWithNotNullAssertionOperator`, `SwallowedException` (narrow exception name regex `^(_|expected|ignored)$`), `ThrowingExceptionFromFinally`, `ExceptionRaisedInUnexpectedLocation`, `TooGenericExceptionThrown`.
  - *Group B (Complexity):* `CognitiveComplexMethod` (threshold 15), `CyclomaticComplexMethod` (threshold 15), `NestedBlockDepth` (threshold 4), `ComplexCondition` (threshold 4), `LongMethod` (threshold 60), and `LargeClass` (threshold 600).
  - *Group C (KDoc):* `OutdatedDocumentation` (flags stale `@param` / `@property` tags against Kotlin signatures), `DeprecatedBlockTag` (enforces `@Deprecated` annotations), and the public-API rules below.
- **Public KDoc policy (`src/main/kotlin` only):**
  - `UndocumentedPublicClass`: every public class, interface, enum, nested/inner class and object of every kind (top-level, nested and companion), in every package.
  - `UndocumentedPublicFunction`: public functions, including endpoints, `@ExceptionHandler`s and Spring Data repository methods (say what a derived query or `@Query` returns, its ordering, and any `@Modifying` / `@Lock` effect). Exempt: `override`s (document the supertype) and `@Bean` factory methods.
  - `UndocumentedPublicProperty`: public properties, constructor properties and enum entries, except in the `dto`, `domain` and `repository` packages. Their fields are data holders and the class KDoc carries the contract, so fields there are not checked by Detekt; instead the class KDoc must cover any unit-bearing or non-obvious field (pawns vs centipawns, milliseconds, percent vs fraction, what `null` means), preferably as prose with `[name]` references, and review checks it.
  - Protected, private and internal declarations, and all test sources, are out of scope.
- **What meaningful KDoc says:** the contract a caller cannot read from the signature: preconditions and accepted ranges, units and score perspective, what `null` or an empty result means, error behavior (thrown, swallowed, mapped to which status), side effects (persistence, engine processes, cookies, caches), blocking/thread-safety and ordering assumptions, and why a non-obvious constant or heuristic exists. Do not restate the name or type (`/** Calculates weaknesses. */` on `calculateWeaknesses()`, `@param fen the FEN`); a one-line summary is enough when that line carries a real contract.
- **Test-scoped accommodations:** Function naming in test source sets supports backtick-delimited descriptive test names; magic numbers in chess coordinate calculations and tests are permitted. Semantic correctness and exception handling rules remain fully active across test sources.
- **Baseline and suppression policy:**
  - Baselines (`backend/config/detekt/baseline-main.xml` and `backend/config/detekt/baseline-test.xml`) record pre-existing legacy issues and include provenance headers.
  - New code and modifications introduced in pull requests must satisfy all blocking rules; new baseline entries must not be introduced for new development.
  - In-source suppressions (`@Suppress("RuleName")`) must be narrowly scoped to the specific function or statement and must be accompanied by an explanatory comment justifying why immediate refactoring is unsuitable.

## Frontend static analysis (ESLint & Knip)

Frontend static analysis pairs Next.js core vital checks with TypeScript ESLint maintainability and defect-prevention rules and Knip codebase analysis:

- **Toolchain & execution:** ESLint 9 (flat config via `frontend/eslint.config.mjs`) runs via `npm run lint` (`eslint --max-warnings 0`) from `frontend/`. Lint tasks are wired into CI's `frontend` job and enforced at the `CI Gate`. Knip runs as an on-demand audit command via `npm run knip` from `frontend/`.
- **Enforced rule groups:**
  - *Group A (Correctness & Null Safety):* `@typescript-eslint/no-non-null-assertion` (prohibits `!` force-unwraps in production code), `no-empty` (`allowEmptyCatch: false`), and `@typescript-eslint/no-unused-vars` (enforces caught error handling or explicit regex naming `^(_|expected|ignored)$`).
  - *Group B (Complexity & Maintainability):* `max-depth` (threshold 4), `complexity` (cyclomatic threshold 15), `no-mixed-operators` (enforces explicit parentheses across binary expressions), `max-lines` (module threshold 500 lines, skipping blank/comment lines), and `max-lines-per-function` (60 lines for utilities/hooks/services; 120 lines for React components and App Router views, skipping blank/comment lines).
  - *Group C (Codebase Hygiene & Dead Code):* Knip (`frontend/knip.json`) audits unused files, unused exports, unused types, and unreferenced dependencies without automated deletion.
- **Test-scoped accommodations:** Test suites under `frontend/src/__tests__/` are exempted from function length, file length, cyclomatic complexity, nesting depth, mixed operators, and non-null assertion checks to accommodate fixture tables and testing-library DOM query assertions.
- **Legacy exemption and suppression policy:**
  - Pre-existing legacy debt is recorded as explicit, file-specific overrides in `frontend/eslint.config.mjs`, with each exemption annotated with its tracking issue (e.g. #678 for `page.tsx`, #685 for composite views).
  - New code and modifications introduced in pull requests must satisfy all blocking rules; new files or un-exempted modules must not be added to the legacy exemption block.
  - In-source suppressions (`// eslint-disable-next-line <rule> -- <justification>`) must be narrowly scoped to the specific statement and must include a mandatory explanatory comment justifying why immediate refactoring is unsuitable.

## Out-of-scope and workflow conventions

Repository conventions and approved task scope take precedence over workflow defaults. Do not create repository conventions or artifacts, including documentation or changelogs, solely to satisfy a workflow unless the approved scope or an existing repository convention calls for them.

If work introduced during a task is later determined to be out of scope, remove it from that change set. If already committed, amend or squash the relevant work where practical; do not leave a standalone cleanup commit.
