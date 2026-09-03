# Research Notes — Registrar API Client Rewrite

## Server Endpoint Inventory (registrar-v2)

The registrar-v2 is a custom Node.js HTTP server (raw `node:http`, no Express/Hono). All routes dispatched in `server/endpoints/handler.ts`.

### Implemented Endpoints

| Endpoint                               | Method | Auth                                                | Request Body                                      | Response Shape                                                                                              |
| -------------------------------------- | ------ | --------------------------------------------------- | ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `/units/<type>/<name>`                 | GET    | Published=public, unpublished=admin/owner           | —                                                 | `{ unit: { path, type, name, state, versions, description, manifest, content, lock, clone, ... } }`         |
| `/units/<type>/<name>/deps`            | GET    | Same as detail                                      | —                                                 | `{ unit, commit, dependencies: [{ path, type, name, relation, floor?, version, sha, state }] }`             |
| `/units/<type>/<name>/files`           | GET    | Same as detail                                      | —                                                 | `{ unit, commit, files: string[] }`                                                                         |
| `/units/<type>/<name>/files/<subpath>` | GET    | Same as detail                                      | —                                                 | `{ unit, commit, path, content }`                                                                           |
| `/search?q=<query>&state=<state>`      | GET    | None (non-admin `state=all` narrows to `published`) | —                                                 | `{ commit, results: [{ path, type, name, state, versions, description, excerpt }], truncated, highlight? }` |
| `/publish`                             | POST   | Bearer PAT or stored PAT + session                  | `{ unit: string, cascade?: boolean }`             | `{ unit, version, tag, commit, created }`                                                                   |
| `/submit`                              | POST   | Bearer PAT or stored PAT + session                  | `{ unit: string, files: Record<string, string> }` | `{ unit, branch, commit, created, pullRequest: { number, url } }`                                           |
| `/resolve`                             | POST   | Same as unit detail                                 | `{ unit: string }`                                | `{ commit, lock, unpublished, diagnostics }`                                                                |
| `/api/auth/config`                     | GET    | None                                                | —                                                 | `{ enabled, firebase?: { apiKey, authDomain, projectId, appId, ... } }`                                     |
| `/api/auth/session`                    | POST   | None                                                | `{ idToken: string }`                             | `{ user, session: true }` + Set-Cookie                                                                      |

### NOT Implemented (described in spec only)

- `GET /units/<type>/<name>/archive?version=X` — tarball download endpoint
- API token infrastructure (`nori_<orgId>_<hex>` format)
- Organization claims / `DEPLOYMENT_ID` / `GET /api/auth/check-access`

## Error Response Envelope

All errors follow: `{ error: { code: string, message: string, diagnostics?: [], unpublished?: [], retryAfterSeconds?: number } }`

## Client Auth Pattern

- `Authorization: Bearer <token>` header — currently a GitHub PAT
- All registrar functions in current client check `!credentials.registrar || !credentials.token` and return NOT_LOGGED_IN failure
- The `repo` credential field is only used by git-dependent commands (publish, submit) which we're eliminating

## Current Client → Server Mapping (all broken)

| Client calls                            | Server expects                          |
| --------------------------------------- | --------------------------------------- |
| `GET /api/skillsets/<name>`             | `GET /units/skillset/<name>`            |
| `GET /api/skills/<name>`                | `GET /units/skill/<name>`               |
| `GET /api/subagents/<name>`             | `GET /units/subagent/<name>`            |
| `GET /api/skillsets/search?q=...`       | `GET /search?q=...&state=published`     |
| `POST /api/resolve` (with version+deps) | `POST /resolve` (with just `{ unit }`)  |
| `POST /api/publish/tag`                 | `POST /publish` (with `{ unit }`)       |
| (none)                                  | `POST /submit` (with `{ unit, files }`) |

## Download Strategy

Since the archive endpoint doesn't exist yet, download has two options:

1. Call the archive endpoint anyway (matching the client spec) — will fail until server implements it
2. Use `/units/<type>/<name>/files` to list files, then fetch each individually

Option 1 is better for now — the client spec expects it, and the server spec plans it. The current download also fails (404 on packument endpoints), so there's no regression.

## Key Type Changes

- `Packument` type → `UnitDetail` type (server's unit response)
- `resolveForPublish` + `requestTag` → single `publishToRegistrar` calling `POST /publish`
- `searchUnits` returns unified results instead of merging 3 endpoints
- New `submitToRegistrar` function needed
- `resolveUnit` returns unit detail (no tarballUrl — that's a separate archive endpoint)

---

# Research Notes — Interactive Detection, Firebase, and @clack/prompts

## Interactive / Non-Interactive Detection (v1 Reference)

The v1 codebase (`~/code/nori/nori-skillsets/src/utils/nonInteractive.ts`) uses a dependency-injected function:

```typescript
isNonInteractiveEnvironment(stdin?, stdout?, env?)
```

Returns `true` (non-interactive) when ANY of:

1. `CI` env var is truthy (anything except `""`, `"0"`, `"false"`)
2. `stdin.isTTY` is not `true`
3. `stdout.isTTY` is not `true`

Key design decisions:

- DI for `stdin`, `stdout`, `env` defaults to process globals — enables clean testing without mocking
- `isTruthyEnvValue` helper treats `null`, `undefined`, `""`, `"0"`, `"false"` (case-insensitive) as falsy
- Separate `isHeadlessEnvironment` for SSH detection (`SSH_TTY`, `SSH_CONNECTION`, `SSH_CLIENT`) — only used for Google SSO browser flow decisions

CLI wiring in v1:

- `autoNonInteractive` computed from `isNonInteractiveEnvironment()` at startup
- Merged with `--non-interactive` / `-n` flag: `isNonInteractive = autoDetect || flag`
- `isInteractive = !isNonInteractive && !isSilent`
- The boolean is threaded to command handlers

## @clack/prompts

Package: `@clack/prompts` (ESM + CJS, TypeScript types included, ~7.3M weekly npm downloads)

Key API:

- `text({ message, placeholder?, validate? })` — single-line input
- `password({ message, mask?, validate? })` — masked input
- `select({ message, options: [{ value, label?, hint? }] })` — single selection
- `multiselect({ message, options })` — multiple selection
- `confirm({ message })` — yes/no boolean
- `isCancel(value)` — check if user pressed Ctrl+C
- `cancel(message)` — styled cancel message
- `intro(message)` / `outro(message)` — session bookends
- `spinner()` — `{ start, message, stop }`
- `log.info()`, `log.warn()`, `log.error()`, `log.success()`, `log.step()`
- `group({ ... }, { onCancel })` — batch prompts with shared cancel handler

## Firebase Client SDK

Package: `firebase` (NOT `firebase-admin`). Client SDK authenticates as a user; admin SDK uses service accounts.

- Requires Node.js 20+ (Firebase JS SDK v12)
- `firebase/auth` is ~50KB minified+gzipped; does not tree-shake well
- Runtime init: `initializeApp(configFromServer)` — config fetched from `GET /api/auth/config`
- Email/password: `signInWithEmailAndPassword(auth, email, password)` → `UserCredential`
- ID token: `userCredential.user.getIdToken()` → JWT string
- Node.js limitations: no phone auth, no popup/redirect OAuth. Email/password works fine.

## Codebase Testing Patterns

- All functions accept `env: NodeJS.ProcessEnv = process.env` for isolation
- `makeTmpHome()` returns `{ home, env: { NORI_HOME: home }, cleanup }`
- Pure functions (no FS) tested without TmpHome, with inline env objects
- `test.each` for parameterized tests
- `describe.skipIf(!permissionsApply())` for permission-dependent tests
- Result types use discriminated unions (`ok: true | false`), not exceptions

---

# Research Notes — Login Command Rewrite (Section 12)

## Architecture Decisions

### Auth Flow Convergence

All Firebase-based auth methods (Google SSO, email/password) converge after authentication:

1. Get a Firebase ID token from the authenticated user
2. Call `POST /api/auth/session` on the registrar with the ID token to establish a session
3. Request an API token from the registrar for persistent CLI auth
4. Store `{ registrar, token }` in credentials.json

API token flow short-circuits: validate format, store directly.

### Credential Changes from Current

- Current login stores: `{ registrar, token, repo? }`
- New login stores: `{ registrar, token }` only — repo URL is discovered from unit detail `clone` field
- `--repo` flag removed from login command
- `repo` field stays in credentials schema (used by clone/promote which remain git-based)

### Module Layout

New modules needed:

- `src/core/firebase.ts` — Singleton Firebase app initialization from dynamic config
- `src/core/googleAuth.ts` — Google OAuth flows (localhost redirect + headless token paste)
- `src/core/apiToken.ts` — API token format validation (`nori_<orgId>_<64hex>`)
- `src/core/auth.ts` — Registrar auth endpoints (fetchAuthConfig, createSession, checkAccess)

Modified modules:

- `src/commands/login.ts` — Full rewrite with interactive/non-interactive routing
- `src/core/interactivity.ts` — Add `isHeadlessEnvironment()` for SSH detection
- `src/cli/run.ts` — Rewire login command registration (new flags, optional instead of required)

### Dependencies

- `firebase` (^12.18.0) — already installed. Use `firebase/app` + `firebase/auth`
- `@clack/prompts` (^1.7.0) — already installed
- `open` — needed for Google SSO localhost flow (opens browser). Well-known package, ESM-only

## Firebase Client SDK in Node.js

- Node.js 18+ officially supported
- Use `initializeApp` + `initializeAuth` with `inMemoryPersistence` (no browser persistence)
- `signInWithEmailAndPassword(auth, email, password)` works in Node.js
- `signInWithCredential(auth, credential)` works with `GoogleAuthProvider.credential(idToken)`
- Popup/redirect flows do NOT work — need manual OAuth code exchange
- `getIdToken(user)` returns JWT string for server verification

## Google SSO Implementation

Two flows, selected based on headless detection:

### Localhost Flow

1. Find available port (start 9876, try 10 ports)
2. Start temp HTTP server
3. Build Google OAuth consent URL with `redirect_uri=http://localhost:{port}`
4. Open browser via `open` package
5. Server captures OAuth callback with `?code=...`, validates CSRF state
6. Exchange code for tokens via `POST https://oauth2.googleapis.com/token`
7. Feed `id_token` to `GoogleAuthProvider.credential()` then `signInWithCredential()`

### Headless Flow

1. Display URL + instructions to user
2. User authenticates in external browser, gets `id_token` from callback page
3. User pastes `id_token` into CLI
4. Feed to `GoogleAuthProvider.credential()` then `signInWithCredential()`

### Headless Detection

Check SSH env vars: `SSH_TTY`, `SSH_CONNECTION`, `SSH_CLIENT`. If any set, offer headless flow.

### OAuth Client IDs

From v1: Desktop client ID (with secret) for localhost, Web Application client ID for headless.

## Registrar Auth Endpoints (from server research)

| Endpoint                 | Method | Request       | Response                                                                |
| ------------------------ | ------ | ------------- | ----------------------------------------------------------------------- |
| `/api/auth/config`       | GET    | —             | `{ enabled, firebase?: { apiKey, authDomain, projectId, appId, ... } }` |
| `/api/auth/session`      | POST   | `{ idToken }` | `{ user, session: true }` + Set-Cookie                                  |
| `/api/auth/check-access` | GET    | Bearer token  | (org membership + admin status — spec only, not yet implemented)        |

**Not yet implemented on server:** API token infrastructure, check-access endpoint, org claims.

## v1 Login Command Patterns

- 770 lines in v1, handles all auth flows inline
- `loginMain()` entry point with `nonInteractive`, `email`, `password`, `google`, `noLocalhost`, `token` params
- Flag validation: mutually exclusive combos rejected early (e.g., `--google` with `--email`)
- Uses `@clack/prompts` `select()` for auth method choice, `text()` for email, `password()` for masked input
- `isCancel()` check after every prompt — exit on Ctrl+C
- After auth, calls `fetchUserAccess()` to display orgs and admin status
- Returns `CommandStatus` — v2 should return discriminated union like other commands

## v2 Command Patterns to Follow

- Functions accept `(options, env, fetcher)` with defaults
- Return discriminated unions (`{ ok: true, ... } | { ok: false, code, message }`)
- Fetcher DI: `(url: string, init?: RequestInit) => Promise<Response>`
- Tests use `makeTmpHome()` + mock fetcher + `beforeEach/afterEach`
- CLI wiring: action maps result to `Outcome` via `*Outcome` helper
- `--non-interactive` flag declared on root program, threaded to login command via `isInteractive()`

---

# Research Notes — Config Command Interactive Mode (Section 13)

## Current State

The config command has five subcommands (`get`, `set`, `add`, `remove`, `unset`) plus `list`. All are flag-driven with no interactive prompts. The only config key is `agents` (allowed: claude, codex, cursor; default: claude).

## V1 Config Interactive Pattern

The v1 config has a 5-step interactive flow (agents multiselect, install dir, redownload toggle, status line toggle, default org). V2 only has the `agents` key, so the interactive flow is simpler.

V1 post-save prompts ("Install for new agents?" / "Remove config for removed agents?") depend on v1-only infrastructure (AgentRegistry, installMain, removeSkillset) that does not exist in v2. These prompts are omitted.

## Design Decisions

### Interactive Flow

When `sks config` is run interactively with no subcommand:

1. `intro("Configure Nori Skillsets")`
2. Load current config to get current agents selection
3. `multiselect()` — "Which agents do you want to use?" with current agents pre-selected, all AGENT_NAMES as options, `required: true`
4. Save selected agents via `configSet`
5. `outro()` with confirmation message

### DI Pattern

Follow login.ts pattern:

- `ConfigInteractiveDeps` type with optional `prompter` field
- Default prompter uses `@clack/prompts` via dynamic import
- Tests inject a mock prompter that returns predetermined values
- This allows testing the interactive flow without mocking modules

### CLI Wiring

The `config` parent command needs a default action for when no subcommand is given:

- If interactive: run the interactive flow
- If non-interactive with no subcommand: show help (same as current behavior)

Commander supports this via `.action()` on the parent command.

### Result Types

Reuse existing `ConfigWriteResult` — the interactive flow ultimately calls `configSet` and returns its result.

Add `"CANCELLED"` to the failure codes for when the user presses Ctrl+C during prompts.

## @clack/prompts Usage

- `multiselect({ message, options, initialValues, required })` — returns array of selected values or cancel symbol
- `isCancel(value)` — check after every prompt
- `cancel(message)` — styled cancel message
- `intro(message)` / `outro(message)` — session bookends
- Dynamic import: `const prompts = await import("@clack/prompts")`

---

# Research Notes — Logout Command Update (Section 14)

## Current State

`src/commands/logout.ts` is 10 lines: calls `clearCredentials(env)` which deletes `~/.nori/credentials.json`. Returns `{ ok: true, path: string }`. Always succeeds. No server call, no Firebase cleanup.

## Spec Requirements

1. Call registrar logout endpoint (if a session exists) to revoke server-side session
2. Clear any cached Firebase state

## Server-Side Logout

The registrar-v2 has `POST /logout` (cookie-based, returns 302 redirect) for the web UI. There is **no** `POST /api/auth/logout` or `DELETE /api/auth/session` API endpoint for Bearer-token-based CLI logout.

Precedent: the archive endpoint (`GET /units/<type>/<name>/archive`) also doesn't exist on the server. The client was coded against the spec anyway, accepting that it will 404 until the server catches up. Same approach for `POST /api/auth/logout`.

## Firebase Cleanup

`firebase.ts` has module-level singletons: `cachedApp: FirebaseApp | undefined` and `cachedAuth: Auth | undefined`. Uses `inMemoryPersistence` — no disk persistence. State only lives in process memory.

To clear:

```typescript
import { signOut } from "firebase/auth";
import { deleteApp } from "firebase/app";

await signOut(cachedAuth);
await deleteApp(cachedApp);
cachedApp = undefined;
cachedAuth = undefined;
```

`signOut` and `deleteApp` both return `Promise<void>`. `deleteApp` renders the app unusable and frees resources. In a CLI that exits soon after, clearing the singletons is sufficient.

## Architecture Decision

The logout function needs the registrar URL and token to call the revocation endpoint. It must load credentials **before** deleting them.

Sequence:

1. Load credentials (get registrar + token)
2. If credentials exist: best-effort `POST /api/auth/logout` with Bearer token
3. Clear Firebase singletons (non-fatal — may not have been initialized)
4. Delete credentials file

Best-effort means: network errors, 404s, auth failures are all silently absorbed. The user should always be able to log out locally even if the server is unreachable.

## DI Pattern

Follow login.ts pattern with a `LogoutDeps` type:

- `revokeSession`: function to call the server logout (default: real HTTP call)
- `clearFirebase`: function to clear Firebase state (default: real cleanup)
- `fetcher`: Fetcher for HTTP calls

Tests inject mock deps that track calls without real Firebase/HTTP.

## Result Type

Keep `LogoutResult = { ok: true; path: string }` unchanged. The logout always succeeds from the user's perspective. No need to surface whether session revocation worked — it's best-effort.

## Files to Modify

- `src/core/auth.ts` — add `revokeSession(registrar, token, fetcher)` function
- `src/core/auth.test.ts` — add tests for `revokeSession`
- `src/core/firebase.ts` — add `clearFirebase()` function
- `src/commands/logout.ts` — update to call revocation + Firebase cleanup before credential deletion
- `src/commands/logout.test.ts` — update tests for new behavior
- `src/cli/run.ts` — minimal change if any (pass fetcher or deps)
- `src/cli/run.test.ts` — may need minor updates

## Testing Patterns

- Auth functions: mock Fetcher, verify URL/method/headers, test success/failure paths
- Firebase cleanup: `clearFirebase` exports the function; tests call it and verify singletons are reset
- Logout command: inject mock `revokeSession` + `clearFirebase` via deps object. Verify call order, verify credentials cleared even on revocation failure.

---

# Research Notes — Submit Outcome PR URL Gap

## Problem

`submitOutcome` in `src/cli/run.ts` (lines 416-436) drops the `pullRequest` field from `SubmitSuccess`. The server returns `{ unit, branch, commit, created, pullRequest: { number, url } }`, which flows correctly through `submitToRegistrar` → `submitUnit`, but `submitOutcome` only puts `name` and `branch` into the `data` object. The PR URL and number are silently lost.

Every other outcome function in `run.ts` surfaces all success fields in `data`. `submitOutcome` is the sole exception.

## Codebase Conventions

- `lines`: the single most pipeable value (paths, tags, branches)
- `data`: all success fields for `--json` output
- `notes`: human-readable summary for stderr

Following `gh pr create` convention and the codebase pattern, the PR URL should be:

- The primary `lines` value (most actionable for piping to `open` or `gh pr view`)
- Included in `data` as `pullRequest: { number, url }`
- Mentioned in `notes` for human-readable output

## Testing Gaps

- No success-path tests exist in `run.test.ts` for any registrar-dependent command (submit, publish, download, search, clone, promote)
- `submitOutcome` is not exported, so it cannot be tested in isolation
- `submit.test.ts` does assert `pullRequest` is returned from `submitUnit`

## Fix Scope

- `src/cli/run.ts`: update `submitOutcome` to include `pullRequest` in data, PR URL in lines, PR info in notes
- `src/cli/run.test.ts`: no new test needed (no existing pattern for mocking registrar in CLI tests)
- `src/commands/submit.test.ts`: already covers `pullRequest` in command-layer tests
