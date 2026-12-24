# Migrating an organization from v1 to v2

Operator runbook for moving one organization's skillsets from the v1 registry
(`nori-registrar` at `<org>.noriskillsets.dev`, uploaded with `nori-skillsets` v1) into the
organization's v2 repository (`nori-registrar-v2`, local or GitHub mode).

What moves: every skillset, skill and subagent the org's v1 registry lists, at its **latest
version only** (no history). What does not move: the central tier (`sessions-platform` and
`public/*`), which every org reads from the central library. After cutover, v2 is the org's only
source of truth and v1 uploads for that org are refused.

Scripts that are executable in v1 stay executable in Git. CLI 0.3.0 and earlier install them without
the bit, so an org whose skills run a script directly (`./run.sh`) needs a later CLI on its machines
before cutover. A machine that already has them is repaired by its next `layer` refresh.

The tool is `nori-skillsets migrate-v1` ([source](src/commands/migrateV1.ts),
[conversion rules](src/core/migrateV1.ts)). It only reads v1, and it never writes or pushes `main`.

## 0. Readiness

1. The org's registrar-v2 is deployed, and you can clone its repository:
   - local mode: `sks clone --registrar https://<org>.<registrar-v2 host> ~/v2-<org>` (any API key of the
     org works for the clone);
   - GitHub mode: `git clone` the GitHub repository with ordinary GitHub credentials.
2. In GitHub mode, machines must already read the org tier from the GitHub repository. After the
   registrar migrates to GitHub its `/git/` endpoint answers 410, and machines still reading it fall
   back to v1 or fail.
3. A v1 read credential for the org: an org API key (`nori_<org>_...`) or the Firebase ID token of an
   org member, exported as `NORI_V1_TOKEN`. Without it the tool uses the v1 CLI's
   `~/.nori-config.json` when that file names the same registrar.
4. A v2 `publish` key for steps 1 and 4: `sks config login --registrar <v2 url> --google` (mints a
   publish-scoped `nori_` key for the signed-in org member), or `--token <key>` with a key an org admin
   created in the registrar UI. Git clone and push need this key; a Firebase sign-in alone cannot clone.
5. Record the starting point: `nori-sessions fleet get-skillsets-v2-readiness` (admin; added by
   nori-sessions #3524).

## 1. Dry run

```sh
export NORI_V1_TOKEN=...        # never pass tokens on the command line
sks migrate-v1 --checkout ~/v2-<org> --v1-registrar https://<org>.noriskillsets.dev --dry-run
```

Each unit gets a line: `create`, `update`, `unchanged`, `cannot-convert` or `skipped`. Its reasons
(`!`) and warnings (`~`) are listed under it, and a `Plan:` line counts each status. `--json` gives
the same data. Nothing is written.

- **cannot-convert**: fix the unit in v1 and upload it again, or accept that it stays behind. Typical
  reasons are an invalid v2 name (uppercase letters, spaces), a missing or unreadable tarball, an
  `mcp/` folder (v2 has no MCP configuration), a stray `nori.json` in a subfolder, a dependency the
  org does not have, or a unit already in v2 with different content.
- **Warnings to read**:
  - `pins skill X 1.0.0; ... v2 ships 1.2.0`: only the latest version moves, so the skillset gets a
    newer dependency than v1 gave it.
  - `shadows shared skill X`: the skillset ships an edited inline copy, and its copy wins in v2.
  - `inline copy identical ... now a declared dependency`: the copy became a dependency.
  - `dropped Git metadata`: the v1 upload swept up a `.git` folder.
- **skipped**: central-tier skillsets.

## 2. Branch and review

```sh
sks migrate-v1 --checkout ~/v2-<org> --v1-registrar https://<org>.noriskillsets.dev --submit
```

This writes the plan onto the `nori/migrate-v1` branch (`--branch` to change it), cut from `main`
(`--base`), as **one commit per run**. A run is one consistent snapshot: skillsets declare the shared
units migrated in the same run, so per-unit commits would leave intermediate states with missing
dependencies. A re-run adds a commit with only the units whose v1 latest changed. The commit message
and pull request carry the per-unit table. The checkout must be clean. Without `--submit` the branch
stays local.

Update the local `main` before a re-run (`git checkout main && git pull --ff-only`). A re-run
fast-forwards a branch that already merged to `main`, so it plans against the v2 edits made since. If
the branch has unmerged commits and `main` has moved on, the run stops with `BRANCH_DIVERGED`: merge
`main` into the branch, or delete the branch if its changes reached `main` another way (a squash
merge). If a run fails before its commit, the checkout is restored and the run can be repeated.

- GitHub remote: `--submit` pushes the branch and opens a pull request (needs `GITHUB_TOKEN` or
  `GH_TOKEN`). The repository's CI runs the registrar's structure validation.
- Local-mode registrar: `--submit` pushes the branch to the registrar. Local mode has no pull
  requests, so review the branch there or locally.

`.nori-migrate-v1.json` at the repository root records, for each migrated unit, the v1 version, the
v1 tarball checksum and a digest of what was written. A re-run uses it to tell a v1 change from a v2
edit:

- v1 unchanged: the unit stays `unchanged`, and any v2 edit is kept.
- v1 changed and the unit untouched in v2: `update`.
- Both changed: `cannot-convert` (pass `--overwrite` to take v1's).

## 3. Merge

- GitHub mode: merge the pull request after review and green CI.
- Local mode: merge the branch into `main` and push `main`
  (`git checkout main && git merge --ff-only nori/migrate-v1 && git push origin main`). The
  registrar's pre-receive hook validates the push.

Merging releases nothing.

## 4. Publish (release tags)

Releases stay with the existing registrar flow. From an up-to-date `main`:

```sh
git -C ~/v2-<org> checkout main && git -C ~/v2-<org> pull --ff-only
sks migrate-v1 --checkout ~/v2-<org> --release
```

`--release` calls the logged-in registrar's `POST /api/publish` for every unit in
`.nori-migrate-v1.json` that is not released yet: shared skills and agents, each after the shared
units it depends on, then skillsets. It first fetches `main` and the release tags from the
checkout's remote, and a unit whose release already holds its current content answers "already
released", so the command is safe to re-run after a failure or after a later copy. It exits 1 while
any unit is not released with its current content, and names each one:

- `already released with other content`: the unit changed on `main` but kept its version. Raise the
  version in its `nori.json` on `main`.
- `still ships skills/X 1.0.0, now released at 1.1.0`: a skillset release holds copies of its
  dependencies, so one released before X changed keeps the older X, even though v1 always installed
  the latest. Raise the skillset's version on `main`, push, and run `--release` again. The tool never
  raises a version itself.

The alternative is the registrar UI's Publish action, one unit at a time, in the same order. In
GitHub mode, UI Publish opens release-request pull requests that must each merge; `--release` uses
the direct publish an authenticated caller gets.

Check the result: `git ls-remote --tags --refs <v2 url> | grep -c '@'` should equal the number of migrated
units after the first copy; each later release adds one.

## 5. Close the gap, flip, refuse

v1 uploads made after step 1 are not yet in v2. Close the gap:

1. Enable the v1-upload refusal for the org (step 6) **first**, so v1 cannot change again.
2. Re-run the dry run. It must show `0 create, 0 update`. If it does not, repeat steps 2 to 4 for the
   delta. Each re-run commits only what changed. Then `--release` must exit 0, including for the
   skillsets that depend on a unit in the delta.
3. Flip the `skillsets-v2` PostHog flag (id 1053666) on for the org.

## 6. Refuse v1 uploads (v2 is the only source of truth)

Set the org's v1 registrar setting. The caller needs the org `admin` or `owner` role (or superadmin)
and must use a Firebase ID token: an org `nori_` API key carries only the `member` role and gets 403.
nori-admin has no command for this; use the settings API:

```sh
curl -X PUT https://<org>.noriskillsets.dev/api/admin/settings/v1UploadsRefused \
  -H "Authorization: Bearer $ADMIN_ID_TOKEN" -H 'content-type: application/json' \
  -d '{"value":"true"}'
# optional: where the refusal message sends authors
curl -X PUT https://<org>.noriskillsets.dev/api/admin/settings/v2RegistrarUrl \
  -H "Authorization: Bearer $ADMIN_ID_TOKEN" -H 'content-type: application/json' \
  -d '{"value":"https://<v2 url>"}'
# check
curl -s https://<org>.noriskillsets.dev/api/admin/settings -H "Authorization: Bearer $ADMIN_ID_TOKEN"
```

After that, every v1 write (`sks upload`, `nori-sessions-upload.sh`, the registrar UI, dist-tags,
metadata, renames) answers HTTP 410 with code `V1_UPLOADS_REFUSED`, pointing to v2. Reads still
work, so machines that have not converged yet keep working. Every org starts with the setting off.

## 7. Verify

- `nori-sessions fleet get-skillsets-v2-readiness` reports the org ready, with no skillset missing
  a release tag.
- The broker's `GET /api/config/features` shows `skillsetsV2: true`.
- Start a session. To move a running one, send `!skillsets <current>` from the web composer; a flag
  flip reaches a claimed machine only at its next converge.
- A v1 upload attempt is refused with the v2 pointer.

## Rollback

Nothing in this runbook changes v1 content, so rollback is cheap:

1. Remove the org's condition from flag 1053666. Machines read v1 again at their next converge.
2. Set `v1UploadsRefused` to `false`.
3. The v2 branch, commits and tags can stay. A later migration re-run continues from
   `.nori-migrate-v1.json`.

## Demo launch (first org, registrar-v2 + skillsets-v2)

Demo is the first org to move. Its registrar-v2 runs in **local mode** beside the broker at
`https://demo.norisessions.com/registrar-v2`; its v1 registrar is `https://demo.noriskillsets.dev`.
The 2026-12-21 dry run against demo's live registrar-v2 (0 units on `main`) planned 132 create and
0 cannot-convert, and the written branch passed the registrar-v2 validator with 0 diagnostics
(report: tilework-tech/nori-monorepo, branch `docs/v1-migration-rehearsal`,
`docs/specs/skillsets-v2-migration-rehearsal-2026-12-21.md`).

**Gate**: every row marked _Ritam_ needs Ritam's explicit go at the time it runs. The release freeze
applies: no tag, release, publish or flag change without it. "Operator" is whoever Ritam names.

| #   | Step                                                                                                                                                                                                                                                                                                                                                                                                | Who        | Gate                                        |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- | ------------------------------------------- |
| 1   | Merge nori-skillsets-v2 #15 and nori-registrar #406; deploy the v1 registrar with #406 to demo (setting stays off)                                                                                                                                                                                                                                                                                  | Operator   | Ritam (merge, deploy)                       |
| 2   | Merge nori-sessions #3524 (whole-machine v1 fallback, readiness command); cut a **stable `broker-v*` release** so demo's broker has it                                                                                                                                                                                                                                                              | Operator   | Ritam (merge, stable release)               |
| 3   | Confirm demo's broker deploy installed registrar-v2 (nori-admin, `deploysRegistrarV2`): it writes `NORI_REGISTRAR_V2_URL`, `NORI_REGISTRAR_V2_API_KEY` and `NORI_REGISTRAR_V2_READ_API_KEY` into the broker `.env`. `GET https://demo.norisessions.com/registrar-v2/livez` answers 200. The flag-on check is `skillsetsV2: true` in step 14; `false` with the flag on means the read key is missing | Operator   | —                                           |
| 4   | Install a v2 CLI with `migrate-v1` from `https://cli.noriskillsets.dev` (verify against the published `.sha256`)                                                                                                                                                                                                                                                                                    | Operator   | Ritam (only if this needs a CLI release)    |
| 5   | Log in to v2 and clone: `sks config login --registrar https://demo.norisessions.com/registrar-v2 --google`, then `sks clone --registrar https://demo.norisessions.com/registrar-v2 ~/v2-demo`                                                                                                                                                                                                       | Demo admin | — (mints a personal publish key)            |
| 6   | Dry run (step 1 of this runbook) with a demo member's v1 ID token. Expect ~132 create, 0 cannot-convert. Read the pin warnings: skillsets pinned to older skill versions get the latest (accepted; listed in the report)                                                                                                                                                                            | Operator   | —                                           |
| 7   | Write and push the branch: `sks migrate-v1 --checkout ~/v2-demo --v1-registrar https://demo.noriskillsets.dev --submit` (pushes `nori/migrate-v1` to the local-mode registrar, never `main`)                                                                                                                                                                                                        | Operator   | Ritam (first write into demo's v2 repo)     |
| 8   | Review the branch, then fast-forward `main` and push (section 3). The pre-receive hook validates                                                                                                                                                                                                                                                                                                    | Operator   | Ritam                                       |
| 9   | Publish: `sks migrate-v1 --checkout ~/v2-demo --release` (shared skills, agents, then skillsets). Check `git ls-remote --tags <v2 url> \| grep -c '@'` equals the unit count                                                                                                                                                                                                                        | Operator   | Ritam (release tags into demo registrar-v2) |
| 10  | Refuse v1 uploads on demo: `v1UploadsRefused=true` and `v2RegistrarUrl=https://demo.norisessions.com/registrar-v2` (section 6). Needs a demo admin/owner Firebase ID token                                                                                                                                                                                                                          | Demo admin | Ritam                                       |
| 11  | Close the gap: re-run the dry run. It must say `0 create, 0 update`; otherwise repeat 7 to 9 for the delta                                                                                                                                                                                                                                                                                          | Operator   | Ritam for any delta release                 |
| 12  | `nori-sessions fleet get-skillsets-v2-readiness` (admin) reports demo ready, no skillset missing a release tag                                                                                                                                                                                                                                                                                      | Operator   | —                                           |
| 13  | Add the condition `org_id = demo` to PostHog flag `skillsets-v2` (id 1053666)                                                                                                                                                                                                                                                                                                                       | Ritam      | Ritam                                       |
| 14  | Verify (below)                                                                                                                                                                                                                                                                                                                                                                                      | Operator   | —                                           |

Order rationale: v1 refusal (10) comes **before** the final copy (11) and the flag flip (13), so v1
cannot change between the last copy and the flip. Reads stay open, so machines still on v1 keep working
until they converge.

### Demo verification

Run each in a fresh session unless noted. A flag flip reaches an already-claimed machine only at its
next converge; send `!skillsets <current>` from the web composer to force it.

- [ ] `GET https://demo.norisessions.com/api/config/features` shows `skillsetsV2: true`.
- [ ] Readiness command reports demo ready (step 12).
- [ ] Fresh session on the org default: org instructions are present (`~/org/.claude/CLAUDE.md` contains
      the demo org block from `sessions`), and org skills are listed.
- [ ] Fresh session on `high-autonomy` (custom agent `clanker`, Claude) starts; this is the skillset that
      failed with `No published release tags` before.
- [ ] Same skillset on Codex (`clanxer`) starts and sees the org instructions.
- [ ] Another custom agent: `jirotective` (`production-debugging`, Codex) or `video-editor` (Claude).
- [ ] An automation: run "Growth-ops task runner" (`demo/growth-ops`) once by hand; it starts on v2.
- [ ] A v1 upload attempt (`sks upload` with the v1 CLI, or `nori-sessions-upload.sh`) answers 410
      `V1_UPLOADS_REFUSED` pointing at the v2 URL.
- [ ] Startup timing stays near the demo v1 baseline (new/ok total p50 5.6s, p90 16.3s) from broker
      `acquire.timing` logs.

### Nightly demo → dev sync

The sync (`scripts/registrar-sync` in nori-monorepo, trigger in the dev org) reads demo's v1 SQLite over
SSH and writes only to **dev's** v1 registrar, so demo's `v1UploadsRefused` does not affect it
(#406 refuses writes on the org's own registrar only). After step 10 it mirrors a frozen demo snapshot:
v2 edits on demo no longer reach dev. Decide before launch whether to retire it or retarget it to
v2 → v2. Do **not** enable `v1UploadsRefused` on dev while the sync runs; the sync would get 410.

### Known gaps at launch

- `nori-sessions-upload.sh` and the `maintaining-org-skillset` skill upload to v1 only. After step 10
  they fail on demo; org-skillset edits must go through the v2 checkout (edit, push, publish).
- Broker onboarding setup uploads to v1 (`core-services/onboarding-setup/upload.ts`). Replaying
  onboarding on demo after step 10 fails.

### Demo rollback

1. Remove the `org_id = demo` condition from flag 1053666 (Ritam). Machines return to v1 at their next
   converge; `!skillsets <current>` forces it.
2. Set `v1UploadsRefused` to `false` on `demo.noriskillsets.dev`.
3. Leave demo's v2 branch, commits and tags in place. Never roll registrar-v2 back below v0.2.0, and do
   not swap to its `previous` release by hand.
4. v2 edits made while demo was on v2 are not in v1. List them with
   `git -C ~/v2-demo log --since=<flip time> main` and re-apply by hand if they matter.
