# Skillsets-v2 client: registrar alignment and auth

The nori-skillsets-v2 CLI client was built in parallel with the nori-registrar-v2 server, and the two do not currently work together. Every HTTP endpoint the client calls will 404 against the server. The client also lacks the interactive auth experience that the original nori-skillsets (v1) provides.

This spec captures the changes needed to make the client work end-to-end with the registrar-v2 server.

**Design principle:** The client is a thin CLI wrapper over the server's HTTP API. The server is the authority for all write operations (submit, publish) and content serving (download, search). The client should not need git installed for any standard operation. `clone` (sparse git checkout for a local working copy) and `promote` (extracting an inlined unit) are the only git-dependent operations and serve as escape hatches for power users who want direct repo access.

## 1. Rewrite registrar API client

The client's `src/core/registrar.ts` calls endpoints that do not exist on the registrar-v2 server. Every endpoint must be remapped. The client also needs to handle the server's actual response shapes rather than the npm-packument-style shapes it currently expects.

**Current client endpoints (all broken):**

- `GET /api/skillsets/<name>`, `GET /api/skills/<name>`, `GET /api/subagents/<name>` — for resolving a unit. These do not exist.
- `GET /api/skillsets/search`, `GET /api/skills/search`, `GET /api/subagents/search` — per-type search. These do not exist.
- `POST /api/resolve` — resolve endpoint exists but at `POST /resolve` (no `/api/` prefix), and the request/response schemas differ.
- `POST /api/publish/tag` — does not exist at all.

**Target server endpoints:**

- `GET /units/<type>/<name>` — unit detail (replaces per-type packument lookups)
- `GET /units/<type>/<name>/deps` — dependency list for download resolution
- `GET /units/<type>/<name>/archive?version=X` — tarball download (new endpoint, see registrar spec)
- `GET /search?q=<query>&state=<state>` — unified FTS5 search
- `POST /resolve` — dependency closure resolution (strict schema: `{ unit: string }` only)
- `POST /publish` — atomic publish (resolve + lock + tag, all server-side)
- `POST /submit` — submit for review (validate + branch + commit + PR, all server-side)

**Response shape changes:**

- Unit detail: server returns `{ unit: { path, type, name, state, versions, manifest, content, lock, clone, ... } }`. The client currently expects a packument-style `{ name, versions: { [v]: { dist: { tarball, shasum } } }, "dist-tags": { latest } }`. The `resolveUnit` function must be rewritten.
- Search: server returns `{ commit, results: [...], truncated, highlight }`. The client expects a bare array of `{ name, description }`.
- Resolve: server returns `{ commit, lock, unpublished, diagnostics }`. The client expects `{ resolved: Record<string, ResolvedDep> }`.

## 2. Rewrite publish command

The client currently does a multi-step git-based publish: sparse-clone the repo, read the manifest, call the registrar for resolution, write `nori.lock` locally, git commit and push to main, then call the registrar to create a tag. This is wrong on multiple levels — the endpoints are broken, the flow duplicates what the server does atomically, and pushing directly to main bypasses any branch protection.

**What to change:**

- The publish command should read the unit from the local cache, then call `POST /publish` with `{ unit: "<type>/<name>" }` and an `Authorization: Bearer <api-token>` header.
- The server handles everything: reads the manifest from the repo, resolves the dependency closure, commits `nori.lock`, and creates the version tag.
- The client receives a success response with the tag and version.
- No git operations needed. No sparse-clone, no commit, no push.

## 3. Rewrite submit command

The client currently does git operations: sparse-clone, create a `nori/<name>` branch, copy files from local cache (dropping vendored `skills/` and `subagents/` dirs), commit, push. It does NOT open a PR, which means the stated flow (submit PR → merge → publish) does not actually work.

**What to change:**

- The submit command should read the unit from the local cache, build the `{ unit, files }` JSON body (same format the server's `/new` builder uses), and call `POST /submit`.
- The server handles validation, branch creation, commit, and PR opening.
- The client receives a success response with the branch name and PR URL.
- No git operations needed.
- The `files` object should contain keys relative to the unit directory (e.g., `"nori.json"`, `"AGENTS.md"`, `"skills/foo/SKILL.md"`) and values as file content strings.
- Vendored `skills/` and `subagents/` directories (materialized dependencies from download) should still be stripped before sending, since those are local-only.

## 4. Rewrite download command

The client currently calls packument-style endpoints that do not exist and expects tarball URLs in the response. The entire download flow must be rebuilt.

**What to change:**

- To resolve dependencies: call `GET /units/<type>/<name>/deps` which returns the transitive dependency list from the server's index (including locked versions).
- To fetch content: call `GET /units/<type>/<name>/archive?version=X` for each unit in the dependency closure. This returns a gzipped tarball.
- Extract each tarball into `~/.nori/skillsets/<name>/` (same cache location).
- Materialized dependencies (skills and subagents from the closure) should be written into the root unit's `skills/` and `subagents/` directories, same as the current behavior.
- The `parseDownloadSpec` function (name@version parsing) can stay as-is.

## 5. Rewrite search command

The client currently fires parallel requests to three per-type search endpoints. The server has a single unified search endpoint.

**What to change:**

- Call `GET /search?q=<query>&state=published` (or `state=all`).
- Parse the server's response shape: `{ commit, results: [{ path, type, name, state, versions, description, excerpt }], truncated, highlight }`.
- If the `--type` flag is used, filter client-side (the server's search is unified and does not accept a type filter, though it may in the future).

## 6. Update sync command

Sync orchestrates download for each cached unit. Once download is fixed, sync should work with minimal changes — it calls `listUnits()` locally and `downloadUnit()` for each.

## 7. Clone stays as git

Clone does a sparse blobless checkout from the org repo with client-side BFS dependency resolution. This is inherently a git operation and stays as-is. It is the escape hatch for users who want a local working copy with their own git identity.

The repo URL should be discoverable from the registrar (the unit detail response includes a `clone` field with `{ url, paths }`) rather than requiring the user to configure it separately via `login --repo`.

## 8. Promote stays as git

Promote extracts an inlined unit from a skillset and makes it a top-level unit in the repo. It is a rare power-user operation that naturally pairs with clone (you want a local working copy to verify the extraction). It stays as a git operation.

Same note about repo URL discovery.

## 9. Add Firebase SDK dependency

Required for Google SSO and email/password sign-in flows. The v1 client uses `firebase/auth` (the client SDK). Add it as a runtime dependency.

The registrar-v2 uses the same Firebase project as v1 (`tilework-e18c5`). The client should fetch the Firebase config dynamically from the registrar via `GET /api/auth/config` rather than hardcoding it.

## 10. Add @clack/prompts dependency

Required for interactive login and config flows. Scope is limited to these two commands — the rest of the CLI stays flag-only for agent consumption.

## 11. Add interactive / non-interactive detection

**What to build:**

- Default: `process.stdin.isTTY && process.stdout.isTTY` determines interactivity.
- Override: a global `--non-interactive` flag forces non-interactive mode.
- Auto-detect: `CI` env var truthy also forces non-interactive.
- When non-interactive: all prompts are skipped, required values must come from flags, and the command fails with a clear message if they are missing.

**Reference implementation:** `~/code/nori/nori-skillsets/src/utils/nonInteractive.ts`.

## 12. Rewrite login command

The current login command takes `--registrar`, `--token`, `--repo` flags and writes them to `credentials.json`. This must be expanded to support Firebase auth flows with interactive prompts.

**Interactive mode (TTY):**

1. Prompt: "Registrar URL" (text input, e.g., `https://foo.noriskillsets.dev`)
2. Fetch Firebase config from `GET /api/auth/config` on that registrar
3. Prompt: "Authentication method" (select: Google SSO, Email/Password, API Token)
4. **Google SSO:** detect headless environment → headless flow (display URL, paste token) or localhost flow (local HTTP server, open browser). Exchange credential for Firebase ID token. Call `POST /api/auth/session` on the registrar to verify. Request an API token from the registrar for persistent CLI auth.
5. **Email/Password:** prompt for email and password. Sign in via Firebase. Same session exchange + API token request.
6. **API Token:** prompt for token (masked input). Validate format (`nori_<orgId>_<64hex>`). Store directly.
7. Store credentials in `~/.nori/credentials.json`: `{ registrar, token }`. Repo URL is discovered from the registrar, not stored.
8. Call `GET /api/auth/check-access` to display the user's org membership and admin status.

**Non-interactive mode:**

- `--registrar <url> --token <api-token>` — store directly, no prompts.
- `--registrar <url> --email <email> --password <password>` — Firebase email/password sign-in, exchange for API token.
- `--google` without `--non-interactive` — Google SSO flow.
- `--google` with `--non-interactive` — refused (SSO requires a browser).

**Reference implementation:** `~/code/nori/nori-skillsets/src/cli/commands/login/login.ts`, `~/code/nori/nori-skillsets/src/cli/commands/login/googleAuth.ts`.

## 13. Update config command

Add clack prompts for interactive mode. When run interactively with no subcommand, present the current settings and prompt for changes.

**Interactive prompts (from v1):**

- `multiselect()` — "Which agents do you want to use?" (claude, codex, cursor)
- Post-change prompts: "Install for new agents?" / "Remove config for removed agents?"

**Non-interactive mode:** unchanged — uses `config set`, `config add`, `config remove`, `config get`, `config list` subcommands with `--value` flags.

## 14. Update logout command

The current logout command clears `credentials.json`. It should also:

- Call the registrar's logout endpoint (if a session exists) to revoke the server-side session.
- Clear any cached Firebase state.

---

## Validation flow

Once all the above is implemented, the following end-to-end flow should work:

1. Start a clean registrar-v2 instance (with DEPLOYMENT_ID and Firebase configured)
2. Set up the registrar with a GitHub PAT via the settings page
3. Load an existing skillset into the local cache (e.g., via v1 `sks switch` into a temp dir, then v2 `sks init`)
4. `sks login` — authenticate with the registrar interactively (Firebase SSO or API token)
5. `sks submit <skillset>` — upload to the registrar (opens a PR on the org repo)
6. Merge the PR (via `gh pr merge` or the GitHub UI)
7. Wait for the registrar to index (~1 min poll)
8. `sks publish <skillset>` — publish the merged skillset (server resolves deps, commits lock, creates tag)
9. `sks search <query>` — find the published skillset
10. Clear the local cache
11. `sks download <skillset>` — download the published skillset from the registrar
12. Verify the downloaded content matches what was uploaded
13. Make a change to the skillset source, re-submit, merge, re-publish, re-download — verify the update propagates
