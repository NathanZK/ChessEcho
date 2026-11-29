# Plan: issue #828

spec: docs/staging/specs/2026-11-29-issue-828-weakness-evidence-lifecycle.md

- [x] T1: Cancel of terminal job returns success
  goal:       Cancel on a finished job returns its current state with 200.
  files:      backend/.../service/weakness/RecurringWeaknessDiscoveryService.kt, its tests, API_CONTRACT.md, frontend WeaknessLibraryView.tsx
  acceptance: ./gradlew test --tests "*RecurringWeaknessDiscovery*" --tests "*RecurringWeaknessControllerTest"
  spec:       #d4

- [x] T2: Rebuild empty active snapshot
  goal:       Rebuild an empty ACTIVE snapshot once occurrences exist.
  files:      RecurringWeaknessDiscoveryService.kt, RecurringWeaknessDiscoveryServiceTest.kt
  acceptance: ./gradlew test --tests "*RecurringWeaknessDiscoveryServiceTest"
  spec:       #d5

- [x] T3: Evidence ordering regression test
  goal:       Lock in the shared ordering between the first evidence item and the representative FEN.
  files:      RecurringWeaknessDiscoveryServiceTest.kt
  acceptance: ./gradlew test --tests "*RecurringWeaknessDiscoveryServiceTest"
  spec:       #d3

- [x] T4: Single-scaled percentages with labelled denominators
  files:      ClusterEvidenceModal.tsx, WeaknessLibraryView.tsx, related tests and fixtures
  acceptance: npm run test -- ClusterEvidenceModal WeaknessesList WeaknessPracticeBridge
  spec:       #d1

- [x] T5: Evidence page restored after practice
  files:      ClusterEvidenceModal.tsx, WeaknessLibraryView.tsx, WeaknessesList.tsx, app/page.tsx, tests
  acceptance: npm run test -- ClusterEvidenceModal WeaknessesList
  spec:       #d2

[parallel] backend (T1–T3) and frontend (T4–T5) are independent; executed sequentially here (tdd).
