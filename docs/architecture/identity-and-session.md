# Identity and Session Foundation

This document describes provider-neutral identity and server-side sessions, and
how authenticated and guest capabilities interact with connected Chess.com
accounts. It does not select or integrate a production identity provider.

## Goals

- One immutable internal identity (`AppUser.id`) that is independent of email,
  display name, or Chess.com username.
- Provider-neutral external identities, persisted and uniquely resolved by
  `(issuer, subject)`.
- Opaque, server-side sessions with a full lifecycle (create, expiry,
  revocation, logout, cleanup) where the raw secret is never persisted or exposed.
- A secure cookie/CSRF/credentialed-CORS request boundary that fails closed.
- An explicit development-only principal that cannot activate in production.

## Persistent identity

`AuthIdentity` decouples the external identity from the internal owner:

| Column | Notes |
|---|---|
| `id` | Surrogate key. |
| `app_user_id` | FK to the immutable `AppUser` (`ON DELETE CASCADE`). |
| `issuer`, `subject` | `UNIQUE(issuer, subject)`; the only identity key. |
| `email_snapshot`, `email_verified` | Optional metadata only. Never keys the identity and never triggers a merge. |
| `created_at`, `last_seen_at` | Timestamps. |

`app_user.email` is nullable (the clean Flyway `V1__baseline.sql`) so a provider-neutral principal can be
provisioned from `(issuer, subject)` claims that carry no email. The `UNIQUE(email)`
constraint is retained; PostgreSQL permits multiple `NULL`s.

Provisioning keys strictly on `(issuer, subject)`: the same pair always resolves to
the same `AppUser`; equal subjects under different issuers stay distinct; and an
`email_snapshot` change never creates or merges an identity.

### First-party local credentials (#276)

Local registration and login do not introduce another identity model. The
canonical email (Unicode surrounding whitespace trimmed, then lowercased with
`Locale.ROOT`, without provider-specific rewriting) is persisted on `AppUser`.
`LocalCredential` has a unique one-to-one foreign key to that `AppUser` and
stores only an adaptive PBKDF2 verifier plus timestamps. It contains no email,
provider subject, or duplicate owner identifier.

`POST /api/register` and `POST /api/login` are covered by the same double-submit
CSRF interceptor as logout and other state-changing APIs. Registration returns
`409 REGISTRATION_CONFLICT` for a duplicate canonical email. Login returns the
same `401 INVALID_CREDENTIALS` response for both unknown email and wrong
password, without issuing a session on failure. `AuthRateLimiter` throttles
both endpoints in-process per canonical email and client address and returns
`429 TOO_MANY_AUTH_ATTEMPTS` before password hashing once a limit is exceeded
(#862; see `API_CONTRACT.md`). Success uses
`IdentitySessionService` and `SessionCookieWriter`; no raw session material is
returned to JSON or persisted in the frontend.

The sign-in page starts with a masked password and provides a keyboard-operable
visibility button whose accessible name and pressed state reflect visibility.
Toggling preserves the controlled value and does not submit the form.

## Opaque sessions

`AuthSession` stores only the SHA-256 hex of a 256-bit opaque secret. The raw
secret lives solely in the `HttpOnly` cookie — never in the database, a response
body, a log line, or browser storage.

Lifecycle (all mutations are `@Transactional`):

- **establish** — resolve/provision the `AuthIdentity` (and `AppUser` if absent),
  create an `AuthSession`, and return the raw secret only for the cookie writer.
- **resolve** — hash the cookie secret, load by `token_hash`, reject if revoked or
  past idle/absolute expiry, otherwise slide the idle window (capped by the
  absolute expiry) and return the principal.
- **revoke** — set `revoked_at` (idempotent).
- **cleanup** — a `@Scheduled` sweep (`chessprobe.auth.session.cleanup-interval-ms`,
  default hourly) deletes revoked/absolutely-expired rows.

Idle and absolute lifetimes come from `chessprobe.auth.session.*` (defaults: idle
30 minutes sliding, absolute 30 days).

## Provider-adapter boundary

`IdentityProviderAdapter.claims(request)` returns already-validated,
provider-neutral `VerifiedIdentityClaims(issuer, subject, emailSnapshot?, emailVerified?)`.
No production provider is wired in this slice. `DevIdentityProvider` is the only
concrete adapter and it exists only inside the development allowlist.

## Request boundary

- **`SessionAuthenticationFilter`** reads the session cookie, resolves it into a
  request-scoped `AuthenticatedPrincipal`, and seeds the readable `XSRF-TOKEN`
  cookie when absent. It never rejects; it fails closed by attaching no principal.
- **`AuthenticatedPrincipalArgumentResolver`** injects the principal and throws
  `UnauthenticatedException` (→ `401`) when a required principal is absent. It
  never exposes the raw secret.
- **`CsrfEnforcementInterceptor`** enforces double-submit CSRF on the
  state-changing endpoints (`POST /api/logout`, `POST /api/dev/session`,
  `POST /api/accounts`, `DELETE /api/accounts/{accountId}/connection`,
  `POST /api/games/import`, `POST /api/games/{id}/analyze`,
  `POST /api/analysis/start`, `POST /api/puzzles/attempt`, `POST /api/puzzles/events`,
  `POST /api/weaknesses/recurring/discover`,
  `POST /api/weaknesses/recurring/jobs/{jobId}/cancel`, `POST /api/register`, and
  `POST /api/login`), comparing the
  `X-XSRF-TOKEN` header to the `XSRF-TOKEN` cookie in constant time
  (`MessageDigest.isEqual`). `GET`, `HEAD`, and `OPTIONS` (including CORS
  preflight) are safe and exempt.
- **`SessionCookieWriter`** writes the `HttpOnly` session cookie and the deletion
  cookie (identical attributes, empty value, `Max-Age=0`).
- CORS gains `allowCredentials(true)` bound to the existing explicit origins.

Any cookie that does not hash to a live, unrevoked, unexpired session yields no
principal, so `GET /api/me` returns `401` — never a partial authenticated state.

## Development-only principal (fail-closed allowlist)

Production runs on the **default** Spring profile (no `prod` profile exists), so
the dev path is gated as an allowlist rather than a `prod` denylist:

1. `DevSessionController` and `DevIdentityProvider` are annotated
   `@Profile("dev", "local")` **and** `@ConditionalOnProperty("chessprobe.auth.dev-mode.enabled")`
   (default off). Under the default/production profile the bean is absent, so
   `POST /api/dev/session` returns `404` regardless of the property.
2. `DevModeStartupGuard` (an always-registered `ApplicationRunner`) aborts boot if
   `chessprobe.auth.dev-mode.enabled=true` while none of `{dev, local}` is active —
   including the default/production profile.

When it does run (explicit `dev`/`local` + property on), the dev principal calls
the same `IdentitySessionService.establishSession` path as any provider.

## Frontend

The SPA bootstraps its session from `GET /api/me` into non-persistent state
(`loading` → `authenticated` / `unauthenticated` / `error`). No session material is
written to `localStorage`. Guest-eligible username-based reads wait for bootstrap
to resolve, but they are not suppressed when the result is `unauthenticated`:
the selected Chess.com username is a guest capability input, not proof of
identity. The UI labels that state as guest mode rather than an authenticated
connection. Session calls send `credentials: 'include'`, and logout sends the
`X-XSRF-TOKEN` header read from the readable cookie. Logout and expiry clear
private state and bump monotonic generation guards so a late in-flight response
can never restore a prior user's data.

### Guest/authenticated capability boundary

| Capability | Guest | Authenticated |
|---|---|---|
| Import Chess.com games | Allowed by username with CSRF, regardless of connection state | Requires explicit ID of the caller's current connection |
| Poll import jobs | Allowed for any job by id | Allowed for jobs the caller started, and for any job of an account the caller is connected to |
| Read games, puzzles, and weakness analysis | Allowed by username, regardless of connection state | Allowed for any existing account ID |
| Read personal Progress | Sign-in required | Requires explicit ID of the caller's current connection |
| Read Decision Timing (long decisions) and a cluster's member positions | Sign-in required | Requires a connection to the account |
| Start or read engine analysis (account or one game) | Allowed by username with CSRF on starts; a guest's run and game analysis are readable only with the account's `X-Analysis-Token`, and a guest without it gets 409 while a run is active | Account analysis requires a connection to the account; game analysis works for any existing account |
| Continue puzzles, evaluate moves, and use analysis UI | Allowed | Allowed |
| Connect or disconnect a Chess.com account | Not allowed | `POST /api/accounts` and `DELETE /api/accounts/{accountId}/connection`; one active connection per user |
| Persist personal training history across devices | Not allowed | Training data is scoped to the authenticated user and selected account |

### Connected Chess.com account rules

`ChessAccount` stores the shared, case-insensitive `(platform, username)`
identity. `AccountConnection` links users to accounts; an account may be linked
by many users, while each user has at most one current connection. The database
enforces that per-user limit. A username, account UUID, or job UUID is a
selector, not an authentication credential.

Authenticated shared-data reads by account ID require a live principal and an
existing account, but do not require a current connection. Guest imports and
username-based reads are independent of connection state. Authenticated
imports and personal Progress require an explicit ID of the caller's current
connection; a missing import/Progress selection returns
`400 ACCOUNT_SELECTION_REQUIRED`.

`POST /api/games/import` persists the complete immutable command snapshot:
account, normalized provider identity, date bounds, sorted time controls, and
player color. Workers reload that snapshot and fail closed with
`INVALID_READY_JOB_CONFIGURATION` rather than trusting a caller request.
`READY`/`UNRESOLVED` state and the supported status, platform, color, date, and
time-control checks are enforced by the baseline database and the domain.
The active-job partial unique index permits only one queued or processing job
per account. `GET /api/jobs/{id}` is open to any guest (the id is an unguessable UUID) and
authorizes signed-in callers by initiator or by a current connection to the job's
account. A start request that finds the active job adopts it instead of failing.

`GET /api/me` returning `401` is a valid guest state, not an application error.
Authentication gates must be applied only to capabilities that require durable
identity, privacy, ownership, or cross-device persistence. Provider integration,
session expiry, and logout must return guest-eligible flows to the guest state
without turning authentication into a global prerequisite.

## Out of scope (follow-ups)

Production provider selection/integration, issue #76 progress, and broader
profiles/account lifecycle management remain out of scope. The pre-production
Flyway history is a single complete `V1__baseline.sql`; no V2/V3 upgrade,
quarantine, reparenting, or placeholder-user backfill exists.
