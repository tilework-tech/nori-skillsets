# Current Progress — INTEGRATION-GAPS remediation (client: `nori-skillsets`)

Spec: `../INTEGRATION-GAPS.md`. This repo is the **client**. Only client-side defects are in
scope here; the registrar-side **P0-1** (forge-PAT-as-identity) belongs to `nori-registrar-v2`.

## Done

### P0-3 — client unit-path singular→plural (this branch)

The client addressed registrar unit endpoints with the singular internal `UnitType`
(`/units/skillset|skill|subagent/<name>`), but the registrar routes on the plural top-level
directory (`skillsets|skills|subagents`). Every `resolveUnit` / `fetchArchive` / `fetchUnitDeps`
request therefore 404'd, making `download`, `sync`, and search-then-download unreachable.

Fix (in `src/core/registrar.ts`):

- Added `UNIT_TYPE_DIRS: Record<UnitType, string>` (`skillset→skillsets`, `skill→skills`,
  `subagent→subagents`) and a `unitTypeDir()` helper.
- Applied it at the three — and only three — `/units/…` URL-construction sites: `resolveUnit`,
  `fetchArchive`, `fetchUnitDeps`.
- The internal `UnitType` stays **singular** everywhere else (response body `type`, `depKindDir`,
  manifest schema, CLI/JSON output are all unchanged). No server change; `/search`, `/publish`,
  `/submit` were already correct (no type in the URL path).

Verified against the local `nori-registrar-v2` checkout: the registrar parses the URL with plural
`TOP_LEVEL_TYPES` and returns a singular `type` in the response body.

Tests: flipped the singular URL stubs in `registrar.test.ts`, `download.test.ts`, `sync.test.ts`,
`clone.test.ts` to the plural contract (they encoded the bug), and added an exact-match (`toBe`)
URL test that locks `resolveUnit` to `/units/skillsets/<name>`. Full suite: 1375 passing. Lint
(types + eslint + prettier) clean.

Docs: `src/core/docs.md` and `src/commands/docs.md` updated to describe the plural directory scheme
and the `unitTypeDir()` mapping.

### P0-2 — remove client-side git (this branch)

The client shelled out to `git` for `clone` / `promote`, injecting the stored token as the HTTPS
password via a temp `GIT_ASKPASS` script — which only works if the client holds a forge credential,
exactly the thing the spec (Q5 / P0-2) forbids. Removed the whole path:

- Deleted `src/core/git.ts`, `src/commands/clone.ts`, `src/commands/promote.ts` (and their tests).
- `src/cli/run.ts`: removed the `clone` / `promote` command registrations, imports, and `*Outcome`
  mappers. CLI help + shell completion regenerate from the live Commander tree, so both dropped the
  verbs automatically.
- `src/testing/verbs.ts`: removed `clone` / `promote` from the canonical `VERBS` list.
- `src/commands/completion.ts`: removed the `clone` / `promote` `ARGUMENT_VALUES` entries.
- `src/core/credentials.ts`: removed the `repo` field entirely (schema, `ResolvedCredentials`, and the
  `NORI_REPO` env read). `NORI_REPO` was consumed only by clone / promote and is now a no-op. Stored
  `credentials.json` files carrying a legacy `repo` key still load — `credentialsSchema` is
  `z.looseObject`, so the key is ignored rather than rejected.
- `src/core/registrar.ts`: deleted the `CloneInfo` type and every `clone?` field. `resolveUnit` now
  returns `name` / `type` / `version` / `versions` only; the client no longer consumes the
  registrar's `clone.url`. Publishing to the org repo stays as the identity-authenticated HTTP
  `submit` / `publish` POSTs — the server performs the git.

Behavior after removal: invoking `clone` or `promote` yields the standard `UNKNOWN_COMMAND` usage
error (exit 2), verified end to end against the built CLI.

TDD: drove the change through the existing command-surface invariant in
`src/cli/completionShell.test.ts` ("offers exactly the verbs the CLI has" — a real bash/zsh execution
asserting the offered verbs equal `VERBS` exactly). Editing `VERBS` first turned it RED while the
commands were still registered; removing the registrations turned it GREEN. Deleted the obsolete
clone / promote / git behavior tests and the `repo`-field / `clone`-field tests rather than inverting
them. Full suite: 1291 passing. Lint (types + eslint + prettier) clean; fresh `dist` build clean.

Docs: `docs.md`, `src/docs.md`, `src/core/docs.md`, `src/commands/docs.md`, `src/cli/docs.md` updated
to remove clone / promote / `git.ts` / `NORI_REPO` / `CloneInfo` and state that all git is
server-side.

### P1-4 — `nori_` API key credential + dead-logout removal (this branch)

Two client-side auth defects closed:

1. **`--token` now stores a validated `nori_` API key.** `apiToken.ts`'s `isValidApiToken`
   (`nori_<org>_<64-hex>`) was dead code — no production caller. A new `storeApiToken()` helper in
   `src/commands/login.ts` runs every `--token` entry point (non-interactive, interactive flag,
   interactive prompt) through `isValidApiToken`; a malformed token is rejected with a new
   `INVALID_API_TOKEN` failure code (mapped to `EXIT_USAGE`/exit 2 in `loginOutcome`) and **nothing**
   is written to the credentials file. The Firebase email/Google SSO paths are unchanged — a Firebase
   ID token stays a valid alternative identity per the target design (registrar accepts either a
   Firebase ID token or a `nori_` key). Flag validation still runs before the token store, so
   combined-flag errors keep returning `INVALID_FLAGS`.
2. **Dropped the dead logout route.** `logout` used to POST `${registrar}/api/auth/logout` — a route
   the registrar does not expose — via `revokeSession`, swallowing the guaranteed failure. Deleted
   `revokeSession` + `RevokeSessionResult` from `src/core/auth.ts`. `src/commands/logout.ts` is now
   local-only: `clearFirebase` (best-effort local SDK teardown) then `clearCredentials`, no network
   call, no credential resolution. `LogoutDeps` narrowed to `{ clearFirebase? }`. This mirrors the
   canonical v1 client (logout is a pure local clear) and removes a try/catch that violated the
   "try/catch only at system boundaries" rule.

TDD: drove (1) through new RED tests in `login.test.ts` (malformed `--token` → `INVALID_API_TOKEN`,
nothing written; a `nori_`-prefixed wrong-length near-miss is also rejected, forcing delegation to
the strict validator) and `run.test.ts` (CLI exit 2 + `INVALID_API_TOKEN`); flipped the happy-path
`--token` tests from raw `pat_abc` strings to a valid `nori_` key (they encoded the old "any string"
contract). For (2), deleted the obsolete `revokeSession` behavior tests in `auth.test.ts` /
`logout.test.ts` rather than inverting them (they exercised removed, incorrect behavior); the
"still clears credentials when clearFirebase throws" test preserves the resilience intent. Full
suite: 1286 passing. Lint (types + eslint + prettier) clean.

Docs: `src/core/docs.md`, `src/commands/docs.md`, `src/docs.md`, and root `docs.md` updated —
"PAT token" mislabel → identity token (`nori_` key or SSO ID token), `revokeSession`/`/api/auth/logout`
removed, `apiToken` validators noted as wired in, logout described as local-only.

**Scope boundary:** the full target — SSO login **issuing** a `nori_` key — needs a registrar
key-mint endpoint (post-P0-1) and is out of scope for this repo. This branch makes the durable
`--token` credential a validated `nori_` key and kills the dead logout route; the SSO path keeps
storing a short-lived (un-refreshed) Firebase ID token as a valid alternative identity. Its ~1h
expiry is a known limitation whose resolution is registrar-side key issuance or the deprecated v1
refresh-token exchange — neither built here (YAGNI: an opaque key has nothing to refresh).

## Remaining client-side work

None currently in scope. The SSO→`nori_`-key exchange depends on registrar work (see scope boundary
above).

## Out of scope (this repo)

- **P0-1** registrar identity fix — lives in `nori-registrar-v2`.
- Storage-model divergence and a shared contract package / e2e tests (spec Q4) — deferred while PoC.

See `RESEARCH-NOTES.md` for the verified contract details and design rationale.
