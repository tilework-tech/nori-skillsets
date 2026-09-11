# Noridoc: src

Path: @/src

### Overview

- TypeScript implementation arranged as CLI parsing, command orchestration, and reusable core operations.
- Tests exercise the same command boundary and real temporary filesystem/Git inputs.

### How it fits into the larger codebase

- [cli](cli/docs.md) calls [commands](commands/docs.md), which compose [core](core/docs.md). [testing](testing/docs.md) supplies isolated fixtures.
- Build output mirrors source paths under `dist`; package-root discovery and source pointers depend on this layout.

### Core Implementation

- Ordinary layering validates tagged roots and locked sibling dependencies before compiling the whole stack. Local preview selects working-tree sources explicitly.
- Commands pass environment and project roots to state and credential operations. The Git credential entry point is also packaged for ordinary Git subprocesses.

### Things to Know

- Keep authentication and output effects at explicit boundaries. Offline removal and inspection must not acquire source dependencies.
- Build before tests that spawn installed entry points; ordinary CLI tests can call the source entry in process.

Created and maintained by Nori.
