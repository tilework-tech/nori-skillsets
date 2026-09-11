# Noridoc: cli

Path: @/src/cli

### Overview

- Public parsing, output formatting, and executable entry points.
- [run.ts](run.ts) registers clone, layer, unlayer, init, status, and config.

### How it fits into the larger codebase

- Calls [command modules](../commands/docs.md) and formats their outcomes without implementing release resolution.
- [sourceLocation.ts](sourceLocation.ts) links help and diagnostics to installed implementation paths. The credential helper bridges ordinary Git to [credential scope checking](../core/gitCredential.ts).

### Core Implementation

- `config` holds settings and authentication verbs. Repository paths resolve at the command boundary; project-scoped repository writes update project state.
- Bare `layer` refreshes selections; `--local` selects working-tree inputs. `unlayer` requires a name or `--all`. `status --path` selects focused ownership inspection.
- JSON emits one success or error document. Plain output keeps data on stdout and diagnostics on stderr.

### Things to Know

- Exit codes are 0 for successful outcomes, 1 for failures, and 2 for usage errors. Output refusals and observed drift are successful outcomes with explicit diagnostics.
- The Git credential helper is a separate protocol entry point, not a public skillsets command. It returns credentials only for the exact configured endpoint and ignores store requests.

Created and maintained by Nori.
