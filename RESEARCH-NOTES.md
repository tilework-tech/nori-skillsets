# Research Notes — INTEGRATION-GAPS remediation (client: `nori-skillsets`)

Spec: `../INTEGRATION-GAPS.md` (the integration gap analysis between this client and
`nori-registrar-v2`). This repo is the **client**; only client-side defects apply here.
The registrar-side defect **P0-1** (forge-PAT-as-identity) is out of scope for this repo.

Client-side defects to close, in the spec's suggested order:

- **P0-3** — unit-path type segment: client sends singular, server matches plural. **(this commit)**
- **P0-2** — remove client-side git (`clone`, `promote`, `git.ts`, `NORI_REPO`, `clone.url`). _(follow-up)_
- **P1-4** — CLI credential should be a `nori_` API key; fix/drop the dead logout route. _(follow-up)_

---

## P0-3 — singular vs plural unit-path (current commit)

### Confirmed contract (verified against `nori-registrar-v2`)

- The registrar **routes on the plural top-level directory name**. `server/persistence/unit.ts`
  `TOP_LEVEL_TYPES` keys are `skillsets` / `skills` / `subagents`; `parseUnitPath("skillset/foo")`
  returns `null`, so a singular path segment never resolves.
- The registrar **returns a singular `type`** in the response body. `versionDetail`/`summaryOf`
  emit `type: parsed.type`, where `parsed.type` is `"skillset"` / `"skill"` / `"subagent"`.

Therefore the client must keep its internal `UnitType` **singular** (the response body, `depKindDir`,
the manifest schema, and every local dir/switch all depend on it) and pluralize **only** the
`/units/…` URL path segment.

### Blast radius (verified by code research)

The client builds a type-bearing `/units/…` path in exactly three functions, all in
`src/core/registrar.ts`:

- `resolveUnit` — `/units/${unitType}/${name}` (loop over `UNIT_TYPE_PATHS`), line ~133.
- `fetchArchive` — `/units/${type}/${name}/archive?version=`, line ~570.
- `fetchUnitDeps` — `/units/${type}/${name}/deps`, line ~647.

`/search`, `/publish`, `/submit` do **not** put a type in the URL (publish/submit carry a plural
`skillsets/<name>` in the request **body**, which is already correct).

`resolveUnit(...).type` is read from the **server envelope** (`unitData.type`, singular), not from
the loop variable, and it flows into `fetchArchive`/`fetchUnitDeps` via `src/commands/download.ts`
(lines 108, 187). `clone.ts` and `promote.ts` also call `resolveUnit` but consume only `.clone.url`.

Every other use of singular `UnitType` is local (filesystem dirs, `depKindDir`, manifest `type`,
client-side search filter) and never enters a URL — all safe to keep singular.

Test stubs that hard-code the singular path (and therefore encode the bug) exist in:
`src/core/registrar.test.ts`, `src/commands/download.test.ts`, `src/commands/sync.test.ts`,
`src/commands/clone.test.ts`. These must flip to the plural contract in lockstep with the fix.

Stale prose to refresh: `src/core/docs.md` and `src/commands/docs.md` (they spell out the singular
`/units/skillset|skill|subagent/<name>` scheme).

### Design decisions

- **Explicit map, not naive pluralization.** Use a `Record<UnitType, string>`
  (`skillset→skillsets`, `skill→skills`, `subagent→subagents`). Google AIP-122 is explicit that
  collection segments must be plural and must **not** "coin" plurals by blindly appending `s`;
  AIP-123 models resources with an explicit singular+plural pair. A `Record<UnitType, …>` also gives
  TypeScript compile-time exhaustiveness if a fourth type is ever added. Cost is 3 literals — a naive
  `${type}s` saves nothing and removes the exhaustiveness check.
- **Substring-collision hazard.** `skill` ⊂ `skills` ⊂ `skillset` ⊂ `skillsets`. New URL assertions
  use **exact** path equality (`toBe`), not `toContain`, so a singular regression cannot pass. The
  existing substring-based `stubFetcher` remains correct after pluralization (verified: the plural
  patterns do not false-match each other because the char after the shared `skill…` prefix differs).

Sources: Google AIP-122 (https://google.aip.dev/122), AIP-123 (https://google.aip.dev/123),
Azure REST API Guidelines (collection segment "unabbreviated, pluralized").

---

## P0-2 — remove client-side git (follow-up, NOT this commit)

Current state (for the next commit; nothing changed here):

- `src/core/git.ts` (~207 lines): `systemGit` runner plus `cloneSparse` / `sparseCheckoutAdd` /
  `commitAll` / `checkoutBranch` / `pushBranch`. Injects the stored token as the HTTPS password via a
  temp `GIT_ASKPASS` script (`buildAuthEnv`). Imported **only** by `clone.ts` and `promote.ts`.
- `src/commands/clone.ts` (`cloneUnit`) and `src/commands/promote.ts` (`promoteUnit`) are the two
  consumers; both resolve a repo URL from `NORI_REPO` (`credentials.repo`) or the registrar
  `clone.url` (`resolveUnit(...).clone?.url`), then shell out to git with the token.
- `NORI_REPO` is read in `src/core/credentials.ts` (`resolveCredentials`). `CloneInfo` /
  `UnitDetail.clone` live in `src/core/registrar.ts`.
- CLI help/completion are generated dynamically from Commander (`src/cli/help.ts`,
  `src/cli/commandTree.ts`) — removing the commands from `src/cli/run.ts` (registered ~306-314 and
  ~336-345) updates them automatically; no static entries to edit.

## P1-4 — `nori_` API key credential + logout (follow-up, NOT this commit)

Current state:

- `login.ts` stores the **Firebase ID token** (email/google flows) or a raw pass-through `--token`
  string (unvalidated) via `saveCredentials` (`credentials.json`, `chmod 0600`). No refresh anywhere.
- Firebase ID tokens live ~1h and are not refreshed (`firebase.ts` calls `getIdToken()` once; no
  `onIdTokenChanged`/`getIdToken(true)`). Standard keep-alive is a refresh-token exchange at
  `securetoken.googleapis.com/v1/token`.
- `apiToken.ts` has `isValidApiToken` / `extractOrgIdFromApiToken` for the
  `nori_<org>_<64-hex>` format, but they are wired into nothing (dead until this item).
- `logout.ts` best-effort POSTs `revokeSession` → `${registrar}/api/auth/logout` (a route the spec
  says the registrar does not expose) inside a swallowing try/catch, then clears local state.

Rationale for the target (`nori_` API key over stored ID token), for the follow-up commit: a
server-issued opaque, prefixed, scoped, revocable key needs no client refresh loop, is instantly
revocable server-side, and is a narrower/scannable secret. Store with `0600` (or OS keychain).
Sources: Firebase "Manage User Sessions" (1h ID token; refresh-token exchange), WorkOS/Logto CLI-auth
guides, Duende token-revocation guidance.
