# Noridoc: cli

Path: @/src/cli

### Overview

- Public parsing, output formatting, and executable entry points.
- [run.ts](run.ts) registers clone, release, layer, unlayer, init, status, and config.

### How it fits into the larger codebase

- Calls [command modules](../commands/docs.md) and formats their outcomes without implementing release resolution.
- [sourceLocation.ts](sourceLocation.ts) links help and diagnostics to installed implementation paths. The credential helper bridges ordinary Git to [credential scope checking](../core/gitCredential.ts); [gitRemote.ts](../core/gitRemote.ts) locates it under `dist` when building per-command Git configuration.

### Core Implementation

- `config` holds settings and authentication verbs. Repository values are normalized at the command boundary with `repositoryLocation`: Git URLs are kept verbatim, checkout paths become absolute. Project-scoped repository writes update project state.
- Bare `layer` refreshes selections; `--local` selects working-tree inputs. `unlayer` requires a name or `--all`. `status --path` selects focused ownership inspection.
- JSON emits one success or error document. Plain output keeps data on stdout and diagnostics on stderr. Status data reports layers, repository, agents, entries, and counts.

### Things to Know

- Exit codes are 0 for successful outcomes, 1 for failures, and 2 for usage errors. Output refusals and observed drift are successful outcomes with explicit diagnostics.
- The Git credential helper is a separate protocol entry point, not a public skillsets command. It returns credentials only for the exact configured endpoint and ignores store requests.
- `release <unit>` prints `Created <tag>. Push it with: git push <remote> refs/tags/<tag>` (just `Created <tag>.` without a remote) or `<tag> already exists with this content.` on stdout, and shadowed-dependency warnings as notes on stderr. Its JSON data holds unit, version, tag, commit, created, warnings and remote. An invalid unit path or a skillset member is a usage error (exit 2).
- Root help describes the release flow (registrar or `release`, then push the tag) and must stay aligned with [README](../../README.md) and the [meta-skill](../../assets/meta-skill/SKILL.md).

Created and maintained by Nori.
