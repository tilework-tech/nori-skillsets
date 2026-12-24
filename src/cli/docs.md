# Noridoc: cli

Path: @/src/cli

### Overview

- Public parsing, output formatting, and executable entry points.
- [run.ts](run.ts) registers clone, release, layer, unlayer, init, status, and config.

### How it fits into the larger codebase

- Calls [command modules](../commands/docs.md) and formats their outcomes without implementing release resolution or release building.
- [testing/verbs.ts](../testing/verbs.ts) lists the public verbs the CLI tests expect `run.ts` to register, so adding or removing a verb means updating both.
- [bin.ts](bin.ts), built to `dist/cli/bin.js`, is the executable every command name resolves to, whether linked by npm from [package.json](../../package.json) `bin` or by the [curl installer](../../scripts/docs.md). [install.test.ts](install.test.ts) tests that installer from the outside: it pipes the script into `/bin/sh` on stdin (as `curl | sh` does) against `file://` releases under a temporary `HOME`, using one real release built by the packager and small stub releases for upgrade, pinning, checksum, and Node-version cases. [release-tag.test.ts](release-tag.test.ts) runs the release workflow's [tag check](../../scripts/check-release-tag.sh) against the real package version.
- [sourceLocation.ts](sourceLocation.ts) links help and diagnostics to installed implementation paths. The credential helper bridges ordinary Git to [credential scope checking](../core/gitCredential.ts); [gitRemote.ts](../core/gitRemote.ts) locates it under `dist` when building per-command Git configuration.

### Core Implementation

- `config` holds settings and authentication verbs. Repository values are normalized at the command boundary with `repositoryLocation`: Git URLs are kept verbatim, checkout paths become absolute. Project-scoped repository writes update project state.
- Bare `layer` refreshes selections; `--local` selects working-tree inputs; `--repository <git-url-or-checkout>` reads a newly named layer from another repository (normalized with `repositoryLocation`) and is remembered on that layer. `unlayer` requires a name or `--all`. `status --path` selects focused ownership inspection.
- JSON emits one success or error document. Plain output keeps data on stdout and diagnostics on stderr. Status data reports layers (each with its own `repository` when it differs from the project's), repository, agents, entries, and counts. `--agent` and the `agents` setting accept every name in [agents.ts](../core/agents.ts).

### Things to Know

- Exit codes are 0 for successful outcomes, 1 for failures, and 2 for usage errors. Output refusals and observed drift are successful outcomes with explicit diagnostics.
- The Git credential helper is a separate protocol entry point, not a public skillsets command. It returns credentials only for the exact configured endpoint and ignores store requests.
- `release <unit>` prints one stdout line built from `created` and `remote`: `Created <tag>.` for a new tag, `<tag> already exists in this checkout.` for a matching unpushed local tag, or `<tag> already exists with this content.` when there is nothing to push; whenever `remote` is set, ` Push it with: git push <remote> refs/tags/<tag>` is appended. Shadowed-dependency warnings are notes on stderr. Its JSON data holds unit, version, tag, commit, created, warnings and remote. The command module marks which refusals are usage errors (an invalid unit path or a skillset member, exit 2); this layer only maps that flag to an exit code.
- Root help describes the release flow (registrar or `release`, then push the tag) and must stay aligned with [README](../../README.md) and the [meta-skill](../../assets/meta-skill/SKILL.md).

Created and maintained by Nori.
