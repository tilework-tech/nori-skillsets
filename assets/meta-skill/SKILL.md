---
name: nori-skillsets
description: Inspect and change agent configuration compiled by nori-skillsets from Git-backed skillsets. Use for layer management, managed output, source preview, ownership conflicts, and publishing skillset changes.
---

# Git-backed skillsets

The nori-skillsets CLI compiles one repository's skillsets into project agent configuration. The public commands
are `clone`, `layer`, `unlayer`, `init`, `status`, and `config`. Use `--help` for exact options and
installed source locations. Commands support `--json`; stdout is one result document. Exit codes
are 0 for success, 1 for a runtime failure, and 2 for invalid usage. Output refusals and drift are
reported within successful results: inspect them before claiming a change was applied.

## Locate source and inspect ownership

```sh
nori-skillsets status --json
nori-skillsets status --path CLAUDE.md --json
nori-skillsets config get repository
```

Status reads project state offline. It reports applied layers in order, versions, source modes,
repository, targets, and ownership/drift. The path filter reports whole-file or block owners.
A project's recorded repository takes precedence over a later change to the global default.

```sh
nori-skillsets clone <git-url-or-local-path> <checkout>
nori-skillsets config set repository --value <checkout>
nori-skillsets config set repository --value <checkout> --project <project>
```

For a registrar, authenticate with `config login --registrar <url>` and clone with
`clone --registrar <url> <checkout>`. The checkout's credential helper uses the same stored key
for ordinary Git fetch/push, scoped to the registrar endpoint. `config logout` removes the stored
key. `NORI_REGISTRAR` and `NORI_TOKEN` environment overrides still take precedence while set.
Other Git hosts use their normal Git/SSH credentials.

## Author and preview

Use an editor, filesystem commands, Git branches, or Git worktrees in the selected checkout.
Repository units have these paths:

- `skillsets/<name>/nori.json`, `nori.lock`, and optional `AGENTS.md` instruction prose.
- `skillsets/<name>/inlined-skills/<skill>/SKILL.md` and supporting files.
- `skillsets/<name>/inlined-subagents/<agent>/SUBAGENT.md` and optional `commands/*.md`.
- Reusable dependencies at `skills/<name>/` or `subagents/<name>/`, each with its own manifest,
  lock and entry file. Declare dependencies in the consuming manifest.

A minimal authored skillset manifest is:

```json
{ "name": "team", "version": "1.0.0", "type": "skillset" }
```

Dependency declarations use exact minimum versions, for example
`"dependencies":{"skills":{"review":"1.0.0"}}`. Preserve supported optional content and
manifest fields. Do not commit old materialized dependency copies as inline authored content.

To create a separate named skillset, copy its source directory and update the manifest name.
A new Git branch does not create a new named skillset. To capture existing project configuration,
use `nori-skillsets init <name>`: it writes into the backing checkout and applies the captured
layer locally, without committing, tagging or pushing.

```sh
nori-skillsets layer team --local --project <project>
nori-skillsets layer --local --project <project>
```

Local preview reads uncommitted roots and dependencies without fetching or requiring releases.
It lasts for that invocation. Source snapshots are saved so later removal cannot incorporate
subsequent edits. The next ordinary `layer` returns to published content.

## Publish with Git

Install the registrar package's standalone `nori-lock` utility using the installation procedure
in the registrar README. Its source is `server/bin/lock.ts`; it ships as a bin in
`nori-registrar-v2`. It runs against an ordinary local Git repository without a registrar service.

```sh
git -C <checkout> fetch --tags
nori-lock --repository <checkout> --unit skillsets/team
git -C <checkout> add skillsets/team
git -C <checkout> commit -m 'Release team 1.0.0'
git -C <checkout> tag skillsets/team@1.0.0
git -C <checkout> push --atomic origin HEAD refs/tags/skillsets/team@1.0.0
nori-skillsets layer team --project <project>
```

Set the manifest version before generating the lock. Publish prerequisite units first if their
required releases do not exist. The lock tool resolves the complete published dependency closure
and writes only the root `nori.lock`; it does not fetch, commit, tag, push, or invent releases.
Even dependency-free releases require a lock with an empty `resolved` map. Release tags use
`<unit-path>@<exact-version>` and are immutable on the registrar. The registrar UI remains a
compatible publication path.

Ordinary `layer` fetches releases and selects the highest stable root version, or the highest
prerelease when no stable release exists. Dependencies come from that root's exact locked commits.
Invalid selected releases fail visibly. Fetching does not switch the editable checkout's branch
or change its authored files. Bare `layer` refreshes all selections in order; adding an existing
selection does not duplicate or move it.

## Remove layers and recover conflicts

```sh
nori-skillsets unlayer team --project <project>
nori-skillsets unlayer --all --project <project>
```

Removal uses saved inputs and ownership records, without fetching or requiring the checkout.
It preserves unrelated files, user prose, and modified output under the writer's ownership rules.
Do not delete agent directories to remove layers.

For an edited generated file, use `status --path` to identify its source, copy wanted changes into
that source, and resolve the local edit deliberately before compiling again. Never discard a
user's edit just to clear a refusal. Files and blocks can have separate outcomes; output writes
are not an all-or-nothing filesystem transaction.

If ownership state cannot be read, removal refuses to guess. Preserve the project and recover a
known-good `.nori/manifest.json` backup, or manually reconcile each generated path with authored
content. Do not erase unreadable state to bypass protection.

Legacy cache/profile content remains untouched. Copy authored content into a selected repository,
reconstruct dependency declarations, preview locally, and generate locks before publishing.
Status and safe full removal remain available for legacy ownership records; source-dependent
operations require explicit repository migration.
