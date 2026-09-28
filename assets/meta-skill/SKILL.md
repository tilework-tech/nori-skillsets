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
nori-skillsets config set repository --value <git-url-or-checkout>
nori-skillsets config set repository --value <git-url-or-checkout> --project <project>
nori-skillsets clone <git-url-or-local-path> <checkout>
```

Applying releases works from a Git URL without a clone. Editing and `layer --local` need a
checkout. For a registrar, authenticate with `config login --registrar <url>`; `layer` then
reaches the registrar's Git URL with the stored key, and `clone --registrar <url> <checkout>`
configures the checkout's credential helper for ordinary Git fetch/push, scoped to the registrar
endpoint. `config logout` removes the stored
key. `NORI_REGISTRAR` and `NORI_TOKEN` environment overrides still take precedence while set.
Other Git hosts use their normal Git/SSH credentials.

## Author and preview

Use an editor, filesystem commands, Git branches, or Git worktrees in the selected checkout.
Repository units have these paths:

- `skillsets/<name>/nori.json` and optional `AGENTS.md` instruction prose.
- `skillsets/<name>/skills/<skill>/SKILL.md` and supporting files, with no manifest: skills that
  belong to the skillset.
- `skillsets/<name>/agents/<agent>/SUBAGENT.md`, optional `commands/*.md` and `hooks.json`.
- Shared units at `skills/<name>/` or `agents/<name>/`, each with its own `nori.json` and entry
  file. Declare the shared units a skillset uses in its manifest.

A minimal authored skillset manifest is:

```json
{ "name": "team", "version": "1.0.0", "type": "skillset" }
```

Dependency declarations use exact minimum versions, for example
`"dependencies":{"skills":{"review":"1.0.0"}}`. Preserve supported optional content and
manifest fields. Do not commit old materialized dependency copies as skillset members.

To create a separate named skillset, copy its source directory and update the manifest name.
A new Git branch does not create a new named skillset. To capture existing project configuration,
use `nori-skillsets init <name>`: it writes into the backing checkout and applies the captured
layer locally, without committing, tagging or pushing.

```sh
nori-skillsets layer team --local --project <project>
nori-skillsets layer --local --project <project>
```

Local preview reads the checkout's working tree without fetching or requiring releases, and
copies the shared units the skillset depends on from the working tree, as a release would. A
shared unit with the same name as one of the skillset's own is left out and reported. It lasts
for that invocation. Source snapshots are saved so later removal cannot incorporate
subsequent edits. The next ordinary `layer` returns to published content.

## Publish

A release is one annotated `<unit-path>@<exact-version>` tag on a commit that holds only that
unit's folder. A skillset release also carries a copy of every shared skill and agent in its
dependency closure, each with its own `nori.json`. Releasing writes nothing to `main`.

Set the new manifest version, commit, and push it to `main`. Then release it with the registrar's
Publish action, or with the registrar's pull-request flow where a merge authorizes the release,
or, for a repository without a registrar, with `nori-skillsets release`. It needs Git and no
registrar:

```sh
nori-skillsets release skillsets/team
git -C <checkout> push origin refs/tags/skillsets/team@1.0.0
nori-skillsets layer team --project <project>
```

`release` works in the checkout the `repository` setting names. It fetches the remote's `main`
and release tags without touching local tags or branches, builds from the remote's `main` (never
local commits, other branches or uncommitted work), creates the commit and tag locally, and
pushes nothing. A checkout without a remote releases its own `main`. Release shared dependencies
first if they have no satisfying release, and push their tags before releasing the skillset;
`release` names them. It refuses a repository whose
remote is the registrar's: publish through the registrar there. It also refuses, before tagging,
a release `layer` could not read, such as one holding a symlink. Pushed release tags cannot be
moved or deleted only where the registrar or the Git host's tag protection enforces it.

Ordinary `layer` lists the skillset's release tags and fetches only the latest release's commit:
the highest stable version, or the highest prerelease when no stable release exists. Invalid
releases fail visibly. When two layers ship a skill or agent of the same name, the later layer
wins. Bare `layer` refreshes all selections in order; adding an existing selection does not
duplicate or move it.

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

Legacy cache/profile content remains untouched. Copy authored content into a checkout, declare
shared dependencies in the manifest, preview locally, and release.
Status and safe full removal remain available for legacy ownership records; source-dependent
operations require explicit repository migration.
