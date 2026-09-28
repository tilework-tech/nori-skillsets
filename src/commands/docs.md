# Noridoc: commands

Path: @/src/commands

### Overview

- Orchestrates repository configuration, cloning, registrar-free releases, compilation, adoption, and inspection.
- Public command registration is owned by [the CLI](../cli/run.ts); internal helpers do not imply public verbs.

### How it fits into the larger codebase

- [stack.ts](stack.ts) prepares inputs through [gitSource.ts](../core/gitSource.ts), compiles through [compile.ts](../core/compile.ts), and applies results through [output.ts](../core/output.ts).
- [clone.ts](clone.ts) performs ordinary Git clone with optional registrar discovery; its scoped credential configuration comes from [gitRemote.ts](../core/gitRemote.ts), the same source published reads use. [config.ts](config.ts) preserves the global agent configuration interface and accepts a Git URL or checkout path for `repository`.

- [release.ts](release.ts) builds a release in the configured checkout through [core/release.ts](../core/release.ts), using [gitSource.ts](../core/gitSource.ts) to find the checkout root and its remote.

### Core Implementation

- Named layering appends only absent names. Bare layering refreshes in recorded order. The whole requested source stack is prepared before output writes.
- The compiler receives the checkout's `skillsets/` folder as its template source directory, or none when the repository is a Git URL.
- Individual removal loads remaining inputs from saved project snapshots, preserving applied versions and local previews without source access. Complete removal sends an empty desired output set directly to the ownership writer; it does not resolve agents, configuration, or sources. Absent selections are no-ops.
- [init.ts](init.ts) captures authored project configuration into the selected checkout's `skillsets/<name>` (captured skills under `skills/`, subagents under `agents/`), refuses an existing unit, and applies the result locally. It refuses a Git URL repository because it must write into a checkout. It checks agent directories and instruction paths for project containment before capture, excludes managed output, and restores instruction prose if application cannot put it back.
- `release` refuses a Git URL `repository` (it needs a checkout) and a remote equal to the logged-in registrar's Git URL (the registrar is the only release writer there). With a remote (`origin`, else the first), it runs one `git fetch --no-tags --prune --refmap=` through the remote's name, with the safe transport allow-list and the checkout's ordinary credentials, for `+refs/heads/main:refs/remotes/<remote>/main` and `+refs/tags/{skillsets,skills,agents}/*:refs/nori/remote-tags/<remote>/{skillsets,skills,agents}/*`. Only those destinations are written or pruned: local `refs/tags/`, `refs/heads/` and `HEAD` are never touched, so `fetch.prune`/`fetch.pruneTags` cannot delete unpushed release tags, and a tag deleted on the remote (or absent after the remote URL changes) drops out of `refs/nori/remote-tags/<remote>/`. It then builds from `refs/remotes/<remote>/main`. Dependencies resolve only to the tags in `refs/nori/remote-tags/<remote>/`, the releases a registrar reading the remote would see; a dependency released only in the checkout is refused as unreleased, with the `git push` commands for its local tags. The unit's own tag is looked up in the remote's namespace first: there it is a replay (reported as already existing, with no local tag created) or a `VERSION_CONFLICT`. A tag only in local `refs/tags/` is reported as existing in the checkout with its push command when it matches, and as `LOCAL_TAG_UNPUSHED` (delete it with `git tag -d` or push it) when it does not. A local tag that is not the remote's tag of the same name is `LOCAL_TAG_DIFFERS`. Otherwise the tag is created in `refs/tags/`, the only ref `release` writes there. A failed fetch refuses the release (`FETCH_FAILED`) rather than falling back to local `main`. Without a remote it builds from `refs/heads/main`. The working tree, index and `HEAD` are never read, and nothing is pushed.
- [inspect.ts](inspect.ts) reports applied source modes, repository identity, ownership, and drift using project state and output only.

### Things to Know

- Clone refuses an existing destination and only cleans up a destination it created. It does not redirect configured projects.
- Config login/logout use the existing credential store independently of agent selection. Environment credential overrides remain effective after stored logout.
- Legacy projects can be inspected and safely cleared with `unlayer --all`; source-dependent operations provide explicit migration guidance. Individual removal requires snapshots.
- Compile refusals are per-path outcomes. They do not mean every desired path was written, and must remain visible to callers.

Created and maintained by Nori.
