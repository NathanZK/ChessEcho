# ChessProbe Agent Instructions

## Repository conventions

- Preserve the Kotlin/Spring Boot backend and Next.js frontend architecture described in `README.md`.
- Keep changes focused on the issue being addressed. Do not perform unrelated refactors.
- Read `docs/engineering/repository-conventions.md` for pre-deployment defaults,
  baseline migration rules, and shared verification and review standards.
  Do not rediscover these conventions per issue.
- Backend validation: `./gradlew ktlintCheck`, `./gradlew detektMain detektTest`, and `./gradlew test` from `backend/`.
  When a change touches persistence, also run `./gradlew sqliteTest` (the desktop build's engine; see `docs/architecture/desktop.md`).
- Frontend validation: `npm run lint`, `npx tsc --noEmit`, `npm run test`, and `npm run build` from `frontend/`.
- Follow the additional generated instructions in `frontend/AGENTS.md` for frontend work.
- Target pull requests at `main`, use a focused branch, reference the issue, and summarize changes and validation.
