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

## Remaining client-side work (follow-up commits, not started)

### P1-4 — `nori_` API key credential + logout

Switch the stored CLI credential to a long-lived `nori_` API key (the `nori_<org>_<64-hex>`
validators already exist in `src/core/apiToken.ts` but are wired into nothing). Today `login.ts`
stores a raw ~1h Firebase ID token with no refresh. Fix or drop the dead `logout` call to
`/api/auth/logout` (a route the registrar does not expose; the client currently swallows the error).

## Out of scope (this repo)

- **P0-1** registrar identity fix — lives in `nori-registrar-v2`.
- Storage-model divergence and a shared contract package / e2e tests (spec Q4) — deferred while PoC.

See `RESEARCH-NOTES.md` for the verified contract details and design rationale.
