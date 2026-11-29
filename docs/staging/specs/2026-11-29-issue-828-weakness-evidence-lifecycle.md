# Issue #828: weakness cluster evidence, navigation and discovery lifecycle

## Decisions

### D1: Percentages are already scaled by the backend
contract:  `RecurringWeaknessResponse.mistakeFrequency` / `blunderRate` are percentages in `[0, 100]`
           (`CommunityWeaknessService` computes `round(x / evaluated * 10000) / 100`). Unchanged.
invariant: Frontend renders `Math.round(value)%` and never multiplies by 100
           (`WeaknessLibraryView` cluster card, `ClusterEvidenceModal` header).
invariant: The rate labels name their denominator: `of N evaluated`, where N is `evaluatedOccurrences`
           (unevaluated occurrences are left out of the rate).
invariant: Severity chips show `evalLossPercentages`, which are shares of all occurrences; they are rounded and
           the distribution header says so (`% of N total`).
test:      ClusterEvidenceModal.test renders `blunderRate: 41.67` as `42% of 12 evaluated`, not `4167%`;
           WeaknessPracticeBridge.test covers the library cluster card. Test fixtures use backend-scaled values.

### D2: Evidence page survives the practice round trip
contract:  The library practice context `{ clusterType, expandedClusterId }` gains `evidencePage?: number`.
           `ClusterEvidenceModal` takes `initialPage?: number` (default 0) and reports its current page through
           `onSelectPractice(puzzle, fullList, page)`. `app/page.tsx` stores the context as it does today and passes
           `initialEvidencePage` back into the library alongside `initialExpandedClusterId`.
invariant: Practising from evidence page k and returning reopens the same cluster's modal on page k. The
           practised position is on that page because page order is deterministic (D3). The library restores once
           per mount (it remounts on each return), so later cluster reloads do not reopen a modal the user closed.
test:      ClusterEvidenceModal.test: `initialPage` is the first page requested, and practising reports the current page.
           PuzzleBackNavigation.test: practise from page 2, go back, and the modal reopens on page 2 (full app round trip).

### D3: Deterministic evidence ordering
`PositionOccurrenceRepository.findAllByChessAccountIdAndPositionIdIn` already orders by
`game.playedAt DESC NULLS LAST, plyNumber ASC, id ASC` (added in #765), and `getClusterPositions` pages through
that order unfiltered. `processCluster` takes the representative FEN from the same unfiltered list, before the
discovery time-control/date filters, so the card's position is always the first evidence position.
test:      RecurringWeaknessDiscoverySnapshotFreshnessTest: the first evidence FEN equals `representativeFen`, including when
           the newest occurrence is a DAILY game that the default discovery filter drops.

### D4: Cancelling a finished job is a no-op success
contract:  `POST /jobs/{jobId}/cancel` on a terminal job (COMPLETED, FAILED, CANCELLED) returns `200` with the
           job's current `RecurringDiscoveryJobResponse` (its status unchanged). Access checks (401/403/404) still
           run first. Starting discovery while a job is active still returns `409 DISCOVERY_JOB_CONFLICT` (#855, unchanged).
invariant: The job's state never changes once it is terminal.
invariant: Frontend: if the cancel response is `COMPLETED`, the library reloads clusters for the selected type.
test:      Service, JobAccess, Hardening and Concurrency tests assert the terminal state is returned (no throw);
           RecurringDiscoveryJobAccessIntegrationTest asserts a second cancel returns 200 CANCELLED over HTTP.
           API_CONTRACT.md cancel section updated.

### D5: An empty active snapshot is rebuilt once data exists
contract:  In `resolveSnapshotForType`, an ACTIVE snapshot with `totalPositions == 0` is reused only while
           `occurrenceRepository.countByChessAccountId(accountId) == 0`. Otherwise the service calls
           `clusteringService.generateClusterSnapshot(accountId, type, promoteToActive = true).join()`, which
           marks the old snapshot SUPERSEDED. Failures are reported through the existing
           `failedTypes`/`unavailableTypes` path.
invariant: Snapshots that have data are always reused (no extra clustering cost).
test:      RecurringWeaknessDiscoverySnapshotFreshnessTest: empty snapshot plus occurrences regenerates; empty snapshot with
           zero occurrences is reused; a populated snapshot is reused without counting occurrences.

convention: Kotlin follows Detekt/ktlint as in docs/engineering/repository-conventions.md; React keeps props-down
            state (no new global store); tests are behavioural (RTL for the UI, Mockito-backed service tests).

deferred:  Executor/admission-control investigation and severity-taxonomy alignment (issue "Investigations").
           Both are explicitly out of scope.

## Working notes
- The corpus providers cluster every occurrence of the account, not only analysed ones, so "has occurrences"
  is the right test for whether a new snapshot could be non-empty. `PositionClusteringService` publishes an empty
  snapshot only for an empty corpus, so regeneration cannot repeat on every discovery.
