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

## Remaining client-side work (follow-up commits, not started)

### P0-2 — remove client-side git

Delete `src/core/git.ts`, `src/commands/clone.ts`, `src/commands/promote.ts`, the `NORI_REPO`
credential/env consumption, and the `clone.url` (`CloneInfo` / `resolveUnit(...).clone`) plumbing.
`git.ts` is imported only by `clone.ts` and `promote.ts`; the CLI help/completion are generated
dynamically from Commander, so removing the command registrations in `src/cli/run.ts` updates them
automatically. Power users run `git clone` themselves; publishing stays as a plain HTTP call.

### P1-4 — `nori_` API key credential + logout

Switch the stored CLI credential to a long-lived `nori_` API key (the `nori_<org>_<64-hex>`
validators already exist in `src/core/apiToken.ts` but are wired into nothing). Today `login.ts`
stores a raw ~1h Firebase ID token with no refresh. Fix or drop the dead `logout` call to
`/api/auth/logout` (a route the registrar does not expose; the client currently swallows the error).

## Out of scope (this repo)

- **P0-1** registrar identity fix — lives in `nori-registrar-v2`.
- Storage-model divergence and a shared contract package / e2e tests (spec Q4) — deferred while PoC.

See `RESEARCH-NOTES.md` for the verified contract details and design rationale.
