# Current Progress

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

- Section 12: Rewrite login command (Firebase auth, interactive prompts, headless SSO)
- Section 13: Update config command (add clack prompts for interactive mode)
- Section 14: Update logout command (call registrar logout endpoint, clear Firebase state)
