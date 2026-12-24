# Noridoc: commands

Path: @/src/commands

### Overview

- Orchestrates repository configuration, cloning, registrar-free releases, compilation, adoption, and inspection.
- Public command registration is owned by [the CLI](../cli/run.ts); internal helpers do not imply public verbs.

### How it fits into the larger codebase

- [stack.ts](stack.ts) prepares inputs through [gitSource.ts](../core/gitSource.ts), compiles through [compile.ts](../core/compile.ts), and applies results through [output.ts](../core/output.ts).
- [clone.ts](clone.ts) performs ordinary Git clone with optional registrar discovery; its scoped credential configuration comes from [gitRemote.ts](../core/gitRemote.ts), the same source published reads use. [config.ts](config.ts) preserves the global agent configuration interface and accepts a Git URL or checkout path for `repository`.
- [release.ts](release.ts) is the registrar-free release path. It owns everything about the checkout and its remote (settings, registrar refusal, the fetch, identity, push hints) and hands a source ref and a release-tag namespace to `buildRelease` in [core/release.ts](../core/release.ts), which owns the release content. It reuses `checkoutRoot`, `checkoutRemote`, `gitRunner`, `isolatedGitEnv` and `TRANSPORTS` from [gitSource.ts](../core/gitSource.ts), so it finds the same remote (`origin`, else the first) that published reads use, and it compares the remote URL against `registrarGitUrl` from [gitCredential.ts](../core/gitCredential.ts).

```
releaseUnit (commands/release.ts)
  config.repository[0] -> checkoutRoot -> checkoutRemote
  remote?  yes: git fetch -> source  refs/remotes/<remote>/main
                             releases refs/nori/remote-tags/<remote>/
           no:               source  refs/heads/main, releases refs/tags/
  git var GIT_AUTHOR_IDENT -> actor
  buildRelease(source, releases, unit, actor)   (core/release.ts)
  -> ReleaseResult (ok + remote to push to | code + message + usage flag)
```

### Core Implementation

- Named layering appends only absent names. Bare layering refreshes in recorded order. The whole requested source stack is prepared before output writes.
- Each layer is read from its own repository: the one recorded on its manifest layer record, else the `--repository` named for a new layer, else the project's. A folder's first layer sets the project repository (the recorded one, else `--repository`, else the configured setting). Layers sharing a repository go through one `prepareSources` call, the stack keeps the order it was asked for, and later layers still win same-named units. A layer's `repository` is recorded only when it differs from the project's, so refreshes and `status` see where it came from.
- The compiler receives the checkout's `skillsets/` folder as its template source directory, or none when the repository is a Git URL.
- Individual removal loads remaining inputs from saved project snapshots, preserving applied versions and local previews without source access. Complete removal sends an empty desired output set directly to the ownership writer; it does not resolve agents, configuration, or sources. Absent selections are no-ops.
- [init.ts](init.ts) captures authored project configuration into the selected checkout's `skillsets/<name>` (captured skills under `skills/`, subagents under `agents/`), refuses an existing unit, and applies the result locally. It refuses a Git URL repository because it must write into a checkout. It checks agent directories and instruction paths for project containment before capture, excludes managed output, and restores instruction prose if application cannot put it back.
- `release` validates the unit path before reading any settings, then uses only the first `repository` value. It refuses a Git URL `repository` (it needs a checkout) and a remote whose URL, compared without user name, password, trailing `/` or `.git`, equals the logged-in registrar's Git URL (the registrar is the only release writer there). With a remote, it runs one `git fetch --no-tags --prune --refmap= --no-write-fetch-head` through the remote's name, with the safe transport allow-list and the checkout's ordinary credentials (no registrar credential helper is lent), for `+refs/heads/main:refs/remotes/<remote>/main` and `+refs/tags/{skillsets,skills,agents}/*:refs/nori/remote-tags/<remote>/{skillsets,skills,agents}/*`. `--refmap=` stops the remote's configured refspecs from adding destinations, so only those destinations are written or pruned: local `refs/tags/`, `refs/heads/` and `HEAD` are never touched, `fetch.prune`/`fetch.pruneTags` cannot delete unpushed release tags, and a tag deleted on the remote (or absent after the remote URL changes) drops out of `refs/nori/remote-tags/<remote>/`. A failed fetch refuses the release (`FETCH_FAILED`) rather than falling back to local `main`.
- The build then reads from `refs/remotes/<remote>/main` and resolves dependencies only against `refs/nori/remote-tags/<remote>/`, the releases a registrar reading the remote would see. Without a remote the checkout is its own repository: it builds from `refs/heads/main` and its own `refs/tags/` are the releases. The working tree, index and `HEAD` are never read, and nothing is pushed; the only ref written in `refs/tags/` is the new release tag.
- The actor comes from the checkout's `git var GIT_AUTHOR_IDENT`; its name is used both as the Git author/committer/tagger name and as the `Nori-Author:` login, since there is no registrar account.
- When a dependency is unreleased on the remote, the command lists any matching local `refs/tags/<unit>@*` tags and appends a `git push <remote> <ref>` line for each, because a release only this checkout has does not count until pushed.
- Init captures with project-scope agent locations (`findAgent` without a scope), whatever the folder.
- [migrateV1.ts](migrateV1.ts) is `migrate-v1`. It reads the org's v1 registry through [v1Registrar.ts](../core/v1Registrar.ts), and asks [core/migrateV1.ts](../core/migrateV1.ts) for the per-unit plan against the checkout's unit folders, its `.nori-migrate-v1.json` record and its release tags. A dry run stops there. A write checks out the migration branch (refusing `main`, `master`, the base, and a dirty checkout), first fast-forwarding a branch whose commits the base already has and refusing one that has diverged from it, so the plan always sees the v2 edits the base holds. It rewrites only `create`/`update` folders, and force-stages exactly those folders plus the record, because units can ship their own `.gitignore`. Before committing once, it checks that the index holds exactly the converted files with their modes (no gitlinks). A failure before the commit restores the checkout, so the run can be repeated. `--submit` pushes only `refs/heads/<branch>`, and opens a pull request when the remote's configured URL (before `insteadOf`) is on GitHub. `--release` runs on `main` and publishes recorded units through `publishToRegistrar`, shared units first. The runbook is [MIGRATING-FROM-V1.md](../../MIGRATING-FROM-V1.md).
- [inspect.ts](inspect.ts) reports applied source modes, repository identity, ownership, and drift using project state and output only.

### Things to Know

- Clone refuses an existing destination and only cleans up a destination it created. It does not redirect configured projects.
- Config login/logout use the existing credential store independently of agent selection. Environment credential overrides remain effective after stored logout.
- `migrate-v1 --release` can run again after `main` has moved. A registrar then refuses every existing version, even with the same content, so each unit is first compared with its release on the remote (`compareRelease` in [release.ts](../core/release.ts)). The same content counts as released. Changed content, or a skillset release that copied older dependencies than are released now, is reported and makes the command exit 1. It never raises a version. Shared units are published after the shared units they depend on.
- Legacy projects can be inspected and safely cleared with `unlayer --all`; source-dependent operations provide explicit migration guidance. Individual removal requires snapshots.
- Compile refusals are per-path outcomes. They do not mean every desired path was written, and must remain visible to callers.
- `release` outcomes for the unit's own tag with a remote (the build's result kinds are translated to user-facing codes here). Without a remote, local tags are the releases, so only the first, second and last rows apply and there is never a push hint:

| Situation                                                              | Outcome                                                                           |
| ---------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| Remote already has the tag with the same planned content               | Success, `created: false`, `remote: null` (nothing to push, no local tag written) |
| Remote has the tag with other content                                  | `VERSION_CONFLICT`                                                                |
| Only a local tag exists and it matches                                 | Success, `created: false`, push hint for the remote                               |
| Only a local tag exists and it does not match                          | `LOCAL_TAG_UNPUSHED` (delete with `git tag -d` or push it as it is)               |
| Local tag is a different object from the remote's tag of the same name | `LOCAL_TAG_DIFFERS`, before anything is built                                     |
| No tag anywhere                                                        | Tag created in `refs/tags/`, push hint for the remote                             |

- Invalid unit paths and skillset members are the only usage failures (exit 2); every other refusal, including `RELEASE_FAILED` for unexpected Git errors, is exit 1.

Created and maintained by Nori.
