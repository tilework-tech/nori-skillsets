# Research Notes — INTEGRATION-GAPS remediation (client: `nori-skillsets`)

Spec: `../INTEGRATION-GAPS.md` (the integration gap analysis between this client and
`nori-registrar-v2`). This repo is the **client**; only client-side defects apply here.
The registrar-side defect **P0-1** (forge-PAT-as-identity) is out of scope for this repo.

Client-side defects to close, in the spec's suggested order:

- **P0-3** — unit-path type segment: client sends singular, server matches plural. _(done)_
- **P0-2** — remove client-side git (`clone`, `promote`, `git.ts`, `NORI_REPO`, `clone.url`). **(this commit)**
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

## P0-2 — remove client-side git (this commit)

Settled by spec Q5 / P0-2: delete `clone` + `promote`, `src/core/git.ts`, the `NORI_REPO`
credential/env consumption, and the `clone.url` (`CloneInfo` / `UnitDetail.clone`) plumbing. The
client must never hold a forge credential and never run data-plane git. Publishing stays as a plain
identity-authenticated HTTP POST (`submit` / `publish`, unchanged). Power users run `git clone`
themselves.

### Verified blast radius (code research, exact)

**Delete entire files** (source): `src/core/git.ts`, `src/commands/clone.ts`,
`src/commands/promote.ts`. **Delete entire test files** (they test removed behavior):
`src/core/git.test.ts`, `src/commands/clone.test.ts`, `src/commands/promote.test.ts`.

`src/core/git.ts` exports (all consumed only by clone.ts/promote.ts/git.test.ts): `systemGit`,
`cloneSparse`, `sparseCheckoutAdd`, `commitAll`, `checkoutBranch`, `pushBranch`, plus their option/
result types and `GitRunner`. `buildAuthEnv` (the `GIT_ASKPASS` token injector) is module-internal.

**Edit source:**

- `src/cli/run.ts` — remove the two imports (`cloneUnit`/`CloneResult`, `promoteUnit`/`PromoteResult`,
  ~L23-24), the `clone` command registration (~L306-314), the `promote` registration (~L336-345), and
  the `cloneOutcome` (~L389-414) and `promoteOutcome` (~L464-488) mapping functions.
- `src/testing/verbs.ts` — remove `"clone"` and `"promote"` from `VERBS` (the canonical verb list).
- `src/commands/completion.ts` — remove the `clone` and `promote` entries from `ARGUMENT_VALUES`
  (dead once the tree no longer has them; `unmappedValues` is tree→table so it would not flag them,
  but they must go for consistency).
- `src/core/credentials.ts` — remove `repo` from `credentialsSchema`, from `ResolvedCredentials`,
  the `envRepo`/`NORI_REPO` read, and the `repo:` clause of the `resolveCredentials` return.
- `src/core/registrar.ts` — delete the `CloneInfo` type and every `clone?` field: on `UnitDetail`,
  on the `ResolveResult` success arm, on the two inline `unitData`/`envelope` literal types, and the
  `clone: unitData.clone` line in the `resolveUnit` return. `resolveUnit` keeps `name`/`type`/
  `version`/`versions`. `CloneInfo` is not imported anywhere else.

**Edit tests (trim blocks that exercise removed behavior):**

- `src/core/credentials.test.ts` — remove the `describe("repo field", …)` block.
- `src/core/registrar.test.ts` — remove the two `clone`-field tests.
- `src/cli/run.test.ts` — remove the `describe("clone")` and `describe("promote")` blocks; drop the
  now-meaningless `repo:` key from the `saveCredentials(...)` literals in the `submit` and `publish`
  blocks.

### TDD lever (real invariant, not a "confirms-removal" test)

`src/cli/completionShell.test.ts` ("offers exactly the verbs the CLI has") generates the shell
completion script from the **real** CLI command tree, runs it under bash and zsh, and asserts the
offered top-level candidates equal `[...VERBS, HELP_COMMAND]` **exactly** (`toEqual`, sorted — the
test comment insists on exact, not contains, in **both** directions). So editing `VERBS` to drop
`clone`/`promote` while the commands are still registered makes this test RED (the live tree still
offers them); removing the registrations makes it GREEN. This is a positive command-surface
invariant already in the suite — the TDD skill's "do not add a test that merely confirms removed
behavior" is honored by driving the change through this existing invariant and by _deleting_ the
obsolete behavior tests rather than inverting them. (Requires bash + zsh installed; both are present
— the full baseline of 1375 tests passes.)

### Commander v14 note (web research)

Commander has no `removeCommand()` and needs none: the command tree, help output, and the
dynamically generated completion all read the live `program.commands` array, so not registering a
subcommand removes it everywhere with no leftover artifact. Verify completeness with `tsc --noEmit`
(catches broken/unused imports), `eslint --max-warnings=0` (no-unused-vars), and a final `grep` for
the removed symbol names. Sources: Commander.js README + `lib/help.js` `visibleCommands`
(https://github.com/tj/commander.js), typescript-eslint `no-unused-vars`
(https://typescript-eslint.io/rules/no-unused-vars/).

## P1-4 — `nori_` API key credential + logout (this commit)

Current state (verified in-repo):

- `login.ts` stores the **Firebase ID token** (email/google flows) or a raw pass-through `--token`
  string (**unvalidated** — accepts any string, including a forge PAT) via `saveCredentials`
  (`credentials.json`, `chmod 0600`). No refresh anywhere.
- Firebase ID tokens live ~1h and are not refreshed (`firebase.ts` calls `getIdToken()` once; no
  `onIdTokenChanged`/`getIdToken(true)`). Standard keep-alive is a refresh-token exchange at
  `securetoken.googleapis.com/v1/token`.
- `apiToken.ts` has `isValidApiToken` / `extractOrgIdFromApiToken` for the `nori_<org>_<64-hex>`
  format (`/^nori_([a-z0-9]+(?:-[a-z0-9]+)*)_([a-f0-9]{64})$/`), but they are wired into nothing —
  the only importer is `apiToken.test.ts`.
- `logout.ts` best-effort POSTs `revokeSession` → `${registrar}/api/auth/logout` (a route the
  registrar does **not** expose) inside a swallowing `try/catch`, then clears local state.

### Canonical contract (verified against v1 `nori-skillsets` + `nori-registrar`)

- v1 registrar `authenticate` (`server/src/middleware/auth.ts:64-219`) accepts **two** identities:
  a `nori_` API key (`token.startsWith('nori_')` → sha256 hash → server-side `api_keys` lookup) or,
  in the else branch, a **Firebase ID token** (`verifyIdToken`). So a Firebase ID token **and** a
  `nori_` key are both valid client credentials — this matches the v2 target design
  ("Identity = a Firebase ID token **or** a `nori_` API key, on both sides").
- v1 client `loginWithApiToken` validates the pasted key with `isValidApiToken` and **rejects**
  malformed keys before storing (`src/cli/commands/login/login.ts:341`). This is the pattern to
  mirror on v2's `--token` path.
- v1 `logout` is **local-only**: `updateConfig({ auth: null })`, **no** network call, **no** server
  route. A tree-wide search of the v1 registrar found **no** logout/session/revoke route; the only
  revocation is admin `DELETE /api-keys/:id`. So "clear local credential" is the correct, complete
  logout. Confirmed by external practice: `gh auth logout` and `cargo logout` are local-only and
  explicitly do **not** revoke server-side (cargo prints a "visit the website to revoke" note).
- An opaque long-lived API key needs **no** client refresh loop (nothing to refresh; server
  revokes/rotates). Building refresh-token exchange would be re-implementing the v1 mechanism the
  spec deprecates in favor of the key → **out of scope / YAGNI**.

### Settled implementation decisions (this commit, client only)

1. **Validate `--token` as a `nori_` API key.** Wire `isValidApiToken` into the login token path
   (all three entry points: non-interactive `--token`, interactive `--token`, interactive "API
   Token" prompt) via one helper `storeApiToken(registrar, token, env)` that rejects a malformed key
   with a new `INVALID_API_TOKEN` failure code (mapped to `EXIT_USAGE`, like `INVALID_FLAGS`) and
   does **not** write credentials. The Firebase email/google paths keep `storeCredentials(..., idToken,
"email"/"google")` unchanged — a Firebase ID token stays a valid alternative identity. Flag
   validation (`validateFlags`) already runs **before** the token store, so combined-flag tests
   (`--token`+`--google`, etc.) keep returning `INVALID_FLAGS`.
2. **Drop the dead logout route.** Delete `revokeSession` + `RevokeSessionResult` from `auth.ts`.
   `logout.ts` no longer resolves credentials or calls any server route: it calls `clearFirebase`
   (best-effort, local SDK teardown — a genuine system boundary, kept) then `clearCredentials`.
   `LogoutDeps` narrows to `{ clearFirebase? }`. This also removes a `try/catch` that swallowed a
   guaranteed-to-fail call, honoring the repo rule "only try/catch on system boundaries."

### Scope boundary (explicit)

The full target — SSO login **issuing** a `nori_` key — requires a registrar key-mint endpoint
(post-P0-1) and is **out of scope** for this client repo. This commit makes the client's durable
`--token` credential a validated `nori_` key and removes the dead logout route; the Firebase SSO
path continues to store a (short-lived, un-refreshed) ID token as a valid alternative identity. Its
~1h expiry is a documented known limitation whose resolution is either registrar-side key issuance
or the deprecated v1 refresh-token exchange — neither built here.

Sources: v1 `nori-skillsets` / `nori-registrar` (canonical, read-only); Firebase "Manage User
Sessions" (1h ID token, revocation is a server-side admin action); `gh auth logout` /
`cargo logout` (local-only logout); apikeys.guide + GitHub token-format blog (client-side format
validation is an accepted fast-fail guard, not a security control); RFC 7009 (revocation endpoints
are optional; local-only logout is standards-compliant when none exists).
