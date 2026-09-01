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
