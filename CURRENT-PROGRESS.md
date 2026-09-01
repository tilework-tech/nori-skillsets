# Current Progress

## Completed: Submit Outcome PR URL Fix (2026-09-01)

Fixed `submitOutcome` in `src/cli/run.ts` to surface the `pullRequest` field (PR number and URL) that was previously dropped from CLI and JSON output. Every other outcome function in run.ts surfaces all success fields; submit was the only exception.

### Changes

**src/cli/run.ts** — Fixed `submitOutcome` function

- `lines` changed from `[result.branch]` to `[result.pullRequest.url]` (PR URL is the most actionable value for piping, matching `gh pr create` convention)
- `data` now includes `pullRequest: result.pullRequest` alongside existing `name` and `branch`
- `notes` updated to include PR number: `submitted <name> on branch <branch> — PR #<number>`

**src/cli/docs.md** — Updated submit command documentation

- Reflects that stdout is now the PR URL, notes include the PR number, and `--json` data includes the full `pullRequest` object

**RESEARCH-NOTES.md** — Added research notes documenting the gap

### Totals

- 0 new tests (existing test at `submit.test.ts:74` already covers `pullRequest` passthrough)
- 1374 tests passing
- TypeScript clean, ESLint clean, Prettier clean

## Completed: Dead Code Cleanup — fetchTarball (2026-09-01)

Removed the unused `fetchTarball` function and `FetchTarballResult` type from `src/core/registrar.ts`. The download command was rewritten in an earlier commit to use `fetchArchive` (server-specific authenticated endpoint), making `fetchTarball` (generic URL→buffer fetch) dead code.

### Changes

**src/core/registrar.ts** — Removed dead code

- Deleted `FetchTarballResult` type and `fetchTarball` function (~50 lines)
- No production code imported or called this function

**src/core/registrar.test.ts** — Removed dead tests

- Removed `fetchTarball` import
- Removed `describe("fetchTarball")` block (5 tests)

**src/core/docs.md** — Updated documentation

- Removed two stale references to the deleted `fetchTarball` function

### Totals

- 5 tests removed (1379 → 1374 total), all passing
- TypeScript clean, ESLint clean, Prettier clean

## Completed: Registrar API Client Rewrite (2026-09-01)

Rewrote the CLI client to align with the registrar-v2 server's actual API.

### Changes

**src/core/registrar.ts** — Complete rewrite

- Removed: `Packument` type, `resolveForPublish`, `requestTag`, `UNIT_TYPE_ENDPOINTS`
- Added: `resolveUnit` (GET /units/<type>/<name>), `searchUnits` (GET /search), `publishToRegistrar` (POST /publish), `submitToRegistrar` (POST /submit), `fetchArchive` (GET /units/<type>/<name>/archive), `fetchUnitDeps` (GET /units/<type>/<name>/deps)
- All functions use Fetcher DI pattern and Result discriminated unions
- Auth via Bearer token in all functions

**src/commands/publish.ts** — Complete rewrite

- Removed all git operations (sparse-clone, commit, push, GitRunner)
- Now validates name then calls `publishToRegistrar`

**src/commands/submit.ts** — Complete rewrite

- Removed all git operations and GitRunner
- Added `collectFiles` helper that reads from cache excluding skills/subagents dirs
- Calls `submitToRegistrar` with files payload

**src/commands/download.ts** — Rewrite

- Uses `fetchArchive` instead of `fetchTarball(tarballUrl)`
- Removed shasum verification
- `fetchArchive` handles auth internally

**All test files** — Rewritten to match new API shapes

- Unit envelope responses instead of Packument
- /units/ URL patterns instead of /api/
- Simplified publish/submit tests (no GitRunner mocking)

**src/cli/run.test.ts** — Updated

- NO_REPO tests replaced with NOT_LOGGED_IN tests

### What remains from the APPLICATION-SPEC

- The archive endpoint (GET /units/<type>/<name>/archive) does not exist on the server yet. The client is coded against the spec. Current download will 404 on the archive endpoint, same as the old code 404'd on the packument endpoints.
- clone.ts and promote.ts still use git operations (by design — these are git-based commands).

## Completed: Interactive Detection & Auth Dependencies (2026-09-01)

Added the foundation pieces for the login/config/logout command rewrites (spec sections 9-11).

### Changes

**src/core/interactivity.ts** — New module

- `isInteractive(options?)` — checks nonInteractiveFlag, CI env var, stdin.isTTY, stdout.isTTY
- `isTruthyEnvValue(value)` — treats null, undefined, "", "0", "false" as falsy
- Dependency-injected for testability (accepts stdin/stdout/env params)

**src/core/interactivity.test.ts** — New test file

- 25 tests covering all interactive/non-interactive conditions

**src/cli/run.ts** — Modified

- Added `--non-interactive` / `-n` global flag to root Commander program

**src/cli/run.test.ts** — Modified

- Added 2 CLI integration tests for --non-interactive and -n flags

**package.json** — Modified

- Added `firebase` (^12.18.0) — client SDK for Google SSO and email/password auth
- Added `@clack/prompts` (^1.7.0) — terminal UI prompts for interactive commands

### What remains from the APPLICATION-SPEC

- Section 13: Update config command (add clack prompts for interactive mode)
- Section 14: Update logout command (call registrar logout endpoint, clear Firebase state)

## Completed: Login Command Rewrite (2026-09-01)

Implemented APPLICATION-SPEC Section 12: complete rewrite of the login command to support Firebase authentication, Google SSO, API token auth, and interactive prompts.

### Changes

**src/core/apiToken.ts** — New module

- `isValidApiToken(token)` — validates `nori_<orgId>_<64hex>` format
- `extractOrgIdFromApiToken(token)` — extracts org ID from valid token

**src/core/auth.ts** — New module

- `fetchAuthConfig(registrar, fetcher)` — GET /api/auth/config, returns Firebase config
- `exchangeSession(registrar, idToken, fetcher)` — POST /api/auth/session
- `checkAccess(registrar, token, fetcher)` — GET /api/auth/check-access
- All follow Fetcher DI pattern and return discriminated unions

**src/core/firebase.ts** — New module

- `initFirebase(config)` — singleton Firebase initialization with inMemoryPersistence
- `firebaseEmailLogin(config, email, password)` — email/password sign-in, returns ID token
- `firebaseGoogleLogin(config, googleIdToken)` — Google credential sign-in, returns ID token

**src/core/googleAuth.ts** — New module

- `googleAuthLocalhost(fetcher)` — local HTTP server, browser open, OAuth code exchange
- `googleAuthHeadless()` — display URL, prompt for id_token paste via @clack/prompts
- `findAvailablePort(start)` — tries 10 ports starting from 9876
- 2-minute timeout, CSRF state validation

**src/core/interactivity.ts** — Modified

- Added `isHeadlessEnvironment(env)` — checks SSH_TTY, SSH_CONNECTION, SSH_CLIENT

**src/commands/login.ts** — Complete rewrite

- Three auth methods: API token (--token), Firebase email/password (--email + --password), Google SSO (--google)
- All options optional; branches on interactive vs non-interactive mode
- Interactive mode: prompts for registrar URL and auth method via @clack/prompts
- Non-interactive mode: requires --registrar plus --token or --email+--password
- Flag validation: mutual exclusion, pairing, --no-localhost only with --google
- LoginDeps DI seam for testing without real Firebase/Google
- Removed --repo option

**src/cli/run.ts** — Modified

- Login options all optional (previously --registrar and --token required)
- Added --email, --password, --google, --no-localhost options
- Removed --repo option
- Computes interactive from isInteractive() using root --non-interactive flag
- Exit code mapping: INVALID_FLAGS/MISSING_REGISTRAR → 2, others → 1

**src/commands/completion.ts** — Modified

- Updated OPTION_VALUES: removed --repo, added --email and --password

**Test files** — New and rewritten

- src/core/apiToken.test.ts: 9 tests for token validation
- src/core/auth.test.ts: 9 tests for auth endpoints with mock fetchers
- src/core/interactivity.test.ts: 5 new tests for isHeadlessEnvironment
- src/commands/login.test.ts: 18 tests for login command (non-interactive token, email/password, flag validation, network errors)
- src/cli/run.test.ts: updated login CLI tests (backward compat, JSON output, exit codes)

**package.json** — Modified

- Added `open` dependency for cross-platform browser launching

### Totals

- 37 new tests added (1312 → 1349 total), all passing
- TypeScript clean, ESLint clean, Prettier clean

## Completed: Config Command Interactive Mode (2026-09-01)

Implemented APPLICATION-SPEC Section 13: added interactive clack prompts to the config command. When `sks config` is run interactively with no subcommand, it presents a multiselect of agents and saves the selection.

### Changes

**src/commands/config.ts** — Added interactive flow

- Added `ConfigInteractiveDeps` type with optional `selectAgents` callback for DI/testing
- Added `ConfigInteractiveResult` discriminated union type
- Added `defaultSelectAgents` — wraps `@clack/prompts` `multiselect()` with intro/outro
- Added `configInteractive(env, deps?)` — loads config, runs agent selection, saves via `configSet`
- No-change detection: if selection matches current config, returns `changed: false` without writing
- Cancel handling: returns `{ ok: false, code: "CANCELLED" }`

**src/cli/run.ts** — Wired interactive config into CLI

- Added `configInteractiveOutcome` mapper (ConfigInteractiveResult → Outcome)
- Modified catch block in `run()`: when `reached.name() === "config"` and `isInteractive()`, runs `configInteractive` instead of `reportMissingCommand`
- Non-interactive mode with no subcommand preserves existing behavior (exit 2, "expected one of...")

**src/commands/config.test.ts** — 7 new tests

- Saves selected agents to config file
- Returns CANCELLED on user cancel
- No write when selection matches current config
- No write when selection matches default agents
- Passes current agents to prompter
- Passes all known agent names to prompter
- Propagates config load failures without calling prompter

### What remains from the APPLICATION-SPEC

- None — all sections complete.

## Completed: Logout Command Update (2026-09-01)

Implemented APPLICATION-SPEC Section 14: updated the logout command to call the registrar's logout endpoint and clear cached Firebase state before deleting local credentials.

### Changes

**src/core/auth.ts** — Added `revokeSession` function

- Calls `POST /api/auth/logout` with Bearer token auth
- Returns discriminated union: `{ ok: true }` or `{ ok: false, code, message }`
- Handles NETWORK_ERROR and AUTH_FAILED cases
- Follows same pattern as `exchangeSession` and `checkAccess`

**src/core/firebase.ts** — Added `clearFirebase` function

- Calls `signOut(cachedAuth)` then `deleteApp(cachedApp)`
- Resets module-level singletons (`cachedApp`, `cachedAuth`) to `undefined`
- No-op when Firebase was never initialized
- Added imports: `signOut` from `firebase/auth`, `deleteApp` from `firebase/app`

**src/commands/logout.ts** — Updated logout with session revocation and Firebase cleanup

- Added `LogoutDeps` type with DI seams for `revokeSession` and `clearFirebase`
- Before clearing credentials: loads them via `resolveCredentials` to get registrar URL and token
- If registrar and token present: best-effort call to `revokeSession` (errors caught)
- Best-effort call to `clearFirebase` (errors caught)
- Always clears credentials and returns `{ ok: true, path }` — logout never fails
- `LogoutResult` type unchanged — backward compatible

**Test files** — 12 new tests

- src/core/auth.test.ts: 3 tests for `revokeSession` (success, AUTH_FAILED, NETWORK_ERROR)
- src/commands/logout.test.ts: expanded from 3 to 12 tests (revocation calls, Firebase cleanup, error resilience, edge cases with missing credentials)

**Documentation** — Updated 3 docs.md files

- src/core/docs.md: added `revokeSession` and `clearFirebase` to module descriptions
- src/commands/docs.md: updated logout description with three-step flow and DI pattern
- src/docs.md: updated login/logout description

### Totals

- 12 new tests added (1355 → 1367 total), all passing
- TypeScript clean, ESLint clean, Prettier clean

### Notes

- The `POST /api/auth/logout` endpoint does not exist on the registrar-v2 server yet. The client is coded against the spec, same as the archive endpoint pattern.
- All APPLICATION-SPEC sections (1-14) are now implemented.

## Completed: Spec Gap Fixes (2026-09-01)

Closed 3 gaps between APPLICATION-SPEC and implementation.

### Changes

**1. Clone/Promote repo URL discovery from registrar**

- `src/commands/clone.ts` — When `credentials.repo` is absent, calls `resolveUnit` to get `clone.url` from the registrar. Added `NOT_LOGGED_IN` failure code and `fetcher?: Fetcher` parameter.
- `src/commands/promote.ts` — Same pattern as clone, queries with `options.skillset`.
- `src/core/registrar.ts` — Added `CloneInfo` type, `clone?: CloneInfo` to `UnitDetail` and `ResolveResult`. `resolveUnit` now parses and returns the `clone` field.

**2. Download server-side dependency resolution**

- `src/commands/download.ts` — Replaced client-side BFS (readDependencies, readLockfile, DepQueue, Lockfile) with server-side resolution via `fetchUnitDeps` (GET /units/<type>/<name>/deps). New `materializeDeps` function and `depKindDir` helper. Graceful degradation when /deps endpoint fails.

**3. Search response commit/highlight fields**

- `src/core/registrar.ts` — `searchUnits` now parses and returns `commit` and `highlight` from the search response envelope. Added these optional fields to `SearchResult`.

### Tests

- `src/core/registrar.test.ts` — 5 new tests (clone info, search commit/highlight)
- `src/commands/clone.test.ts` — 4 new tests (repo URL discovery)
- `src/commands/download.test.ts` — 3 new tests + 7 updated tests (server-side deps)

### Totals

- 12 new tests added (1367 → 1379 total), all passing
- TypeScript clean, ESLint clean, Prettier clean
