# Noridoc: core

Path: @/src/core

### Overview

- Shared parsing, source resolution, compilation, credential handling, and ownership-aware filesystem operations.
- Compilation consumes agent-neutral source values; source acquisition is separate from output application.

### How it fits into the larger codebase

- [gitSource.ts](gitSource.ts) materializes each requested skillset into a temporary folder and hands it to [skillset.ts](skillset.ts), whose values feed [compile.ts](compile.ts). [repository.ts](repository.ts) chooses recorded project identity before the global default.
- [gitRemote.ts](gitRemote.ts) is the single definition of "Git URL vs checkout path" (`isGitUrl`, `repositoryLocation`) and of the per-command registrar credential configuration; it is shared by source reads, [clone](../commands/clone.ts), config writes, [init](../commands/init.ts), and [stack](../commands/stack.ts).
- [release.ts](release.ts) is the client's copy of the registrar's release build, used by the [release command](../commands/release.ts). It shares `isolatedGitEnv`, `checkoutRoot`, `checkoutRemote`, `TRANSPORTS`, `readBlobs` and `validSegment` with [gitSource.ts](gitSource.ts).
- [compiled.ts](compiled.ts) persists applied sources and ownership. [output.ts](output.ts) and [drift.ts](drift.ts) share digest and ownership semantics.

### Core Implementation

- **Published reads** (`prepareSources` without `local`): the remote is the Git URL as given, or a checkout's `origin` remote URL (else its first remote), or the checkout itself when it has no remotes. One `git ls-remote --tags --refs` lists `refs/tags/skillsets/<name>@*`; the latest is the highest stable semantic version, else the highest prerelease. That one tag is fetched with `--depth=1 --no-tags` into a fresh temporary bare repository, and the tagged commit's whole tree is read with batched blob reads. There is no lock file, dependency walk, or tag-to-commit consistency check, and the user's checkout is never fetched into by `layer`.
- **Release builds** ([release.ts](release.ts), `buildRelease`): a port of the registrar's `publishUnit`, `resolveClosure` and `planRelease`/`writeRelease`/`matchesRelease`, written against local Git plumbing (`rev-parse`, `ls-tree -z`, `mktree -z`, `commit-tree`, `mktag`, create-only `update-ref` with an empty old value, so SHA-1 and SHA-256 repositories both work). It resolves the source ref to commit C once and reads everything from C: the unit's `nori.json` (which must name the unit's folder and type), the release tag `<unit>@<version>`, and, for a skillset, each dependency from its own release commit. Every closure unit, direct or transitive, resolves to its latest release tag in the namespace the caller names (`refs/tags/`, or the remote's tags mirrored under `refs/nori/remote-tags/<remote>/`) (highest stable, else highest prerelease), whose manifest is read at the tag; floors are checked afterwards. Unreleased units are listed dependencies first, using the shared manifests on C to walk past them. An existing tag whose commit has C as its only parent and exactly the planned tree is a replay and writes nothing; any other existing tag is a version conflict. The commit message is `Release <unit> <version>` and the tag message is the tag name, each with a `Nori-Author:` trailer; author, committer and tagger come from `git var GIT_AUTHOR_IDENT`. The registrar keeps its own copy of this code; `src/commands/release.test.ts` holds both to one golden tree hash and, with `NORI_REGISTRAR_DIR`, builds the same input with both.
- **Release validation**: every path in the tagged tree must lie under `skillsets/<name>/`; anything else fails the release. Symlinks and unsafe path segments are rejected; other non-regular entries are reported as problems and skipped. The root `nori.json` must match the skillset name, `type: "skillset"`, and the tagged version. Any copied unit (a `skills/<n>` or `agents/<n>` folder that carries a `nori.json`) must have a manifest matching its folder name and type.
- **Local reads** (`local`): require a checkout, not a URL. The skillset folder is read from the working tree, then the transitive closure of `dependencies.skills` / `dependencies.agents` is copied from the working tree's top-level `skills/` and `agents/`, mimicking what a release would bundle. A missing dependency folder is an error. A shared unit whose name matches one of the skillset's own members is not copied (a problem is reported), but its own dependencies still are.
- **Credentials**: registrar credentials are lent only when the remote equals the logged-in registrar's Git URL, by passing `-c credential.<url>.helper=...` (plus `useHttpPath` and disabled redirects) on each Git command. Nothing is written to any Git configuration by source reads; `clone` passes the same entries through `--config` for its new checkout. A checkout's own local `http.*`, `credential.*`, `ssh.*` and `core.sshCommand` settings are passed the same way, so a read through a checkout authenticates as the checkout would (for example a CI checkout's `extraHeader`).
- **Transport safety**: every remote read passes `--` before the remote, a repository value starting with `-` is never a URL, and only the `file`, `git`, `http`, `https` and `ssh` transports are allowed, so a project-controlled repository value cannot reach a Git option or a remote helper. The scratch store is created in the remote's object format (SHA-1 or SHA-256), detected from the `ls-remote` answer.
- **Skillset shape**: a skillset folder's `skills/` and `agents/` hold all its units alike. Members have no `nori.json`; copied shared units carry one, and the reader keeps only their version. Manifest dependency keys are `skills` and `agents`.
- After reading, each layer's `dir` is reset to the checkout's `skillsets/<name>` path, or to the URL for a URL repository, so snapshots never record temporary extraction locations.
- Project manifest version 2 records repository, layer modes/releases (with commit for published reads), saved source inputs, and owned paths. Loads are read-only and reject unsupported newer versions before schema validation. Unknown top-level fields survive compatible updates.
- Compiler composition preserves ordered instruction blocks; for skills, subagents, and commands of the same name, the later layer always wins and versions are never compared. Each clash is reported as a collision naming both layers; `--strict` refuses them, except against the bundled meta-skill, which has lowest precedence. Target capability gaps are diagnosed.
- [paths.ts](paths.ts) checks existing ancestors and leaf paths against the physical project root. The writer preflights desired and recorded paths, including whole files, managed blocks, and JSON keys. Paths that escape through symlinks receive `PATH_ESCAPES_PROJECT`; unrelated safe paths can still proceed. Ownership manifest loads and saves also reject state paths that resolve outside the project.
- The writer validates existing ownership before effects, applies whole-file, delimited-block, and shared-JSON-key ownership rules, and saves state last. Removal checks each claimed path and prunes only empty ancestors of removed output.
- [gitCredential.ts](gitCredential.ts) matches exact protocol, host, port, and path before reading the current shared credential store.

### Things to Know

- Bundling happens at release time, not at read time: whatever copies a release carries are what compile. Published reads therefore need exactly one tag listing and one shallow fetch per skillset.
- The `skillsets_dir` template variable points at the checkout's `skillsets/` folder; for a URL repository there is no such folder and the compiler falls back to the machine skillsets directory under `NORI_HOME`.
- Source preparation failure leaves project output and recorded selections unchanged. Filesystem application is per-path; a refusal leaves user bytes intact, while other paths can succeed.
- Whole-file edits may be handed back when no longer wanted; shared blocks retain enough ownership to avoid silently deleting edited prose. Malformed/interleaved block regions and unmanaged output are refused.
- Digests normalize CRLF to LF but preserve byte identity otherwise. Block canonicalization removes trailing blank lines consistently so generated blocks do not report false drift.
- Template expansion precedes Markdown parsing; code fences do not escape template markers.
- Source Git subprocesses run with an isolated environment (hook-inherited `GIT_DIR`-style variables removed, no prompts, no replace objects).
- Settings and state use atomic file replacement, not a lock across concurrent invocations. Unreadable state is never reset automatically.
- Legacy cache readers may remain for compatibility tests and internal consumers, but public layering obtains no authoritative source from the machine cache.

Created and maintained by Nori.
