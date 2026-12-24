# Noridoc: src

Path: @/src

### Overview

- TypeScript implementation arranged as CLI parsing, command orchestration, and reusable core operations.
- Tests exercise the same command boundary and real temporary filesystem/Git inputs.

### How it fits into the larger codebase

- [cli](cli/docs.md) calls [commands](commands/docs.md), which compose [core](core/docs.md). [testing](testing/docs.md) supplies isolated fixtures.
- Build output mirrors source paths under `dist`; package-root discovery, source pointers, and the Git credential helper path depend on this layout.

### Core Implementation

- Ordinary layering reads, for each requested skillset, the single latest release tag, whose commit already bundles every shared dependency; the whole stack is prepared before compiling. Local preview reads working-tree sources explicitly and bundles dependencies from the same working tree.
- `release` is the one command that writes Git refs into the selected checkout: it mirrors the remote's `main` and release tags into remote-tracking namespaces and creates a single local release tag, leaving the push to the user. Its build ([core/release.ts](core/release.ts)) is a deliberate copy of the registrar's, kept equal by conformance tests rather than shared code, because the registrar is a separate package.
- A compile writes for one of two scopes: a project root equal to the user's home folder compiles every agent target into its user-level locations (machine-wide); any other root uses repository-relative locations. See [core](core/docs.md).
- Layers normally come from the project's repository, but `layer --repository` can read a new layer from another one; that choice is recorded per layer in `.nori/manifest.json`.
- The `repository` setting is either a Git URL or a checkout path; [gitRemote.ts](core/gitRemote.ts) decides which and normalizes it wherever the setting is written or resolved.
- Commands pass environment and project roots to state and credential operations. The Git credential entry point is also packaged for ordinary Git subprocesses, and is passed per invocation to both `clone` and published source reads.

### Things to Know

- Keep authentication and output effects at explicit boundaries. Offline removal and inspection must not acquire source dependencies.
- Build before tests that spawn installed entry points; ordinary CLI tests can call the source entry in process.

Created and maintained by Nori.
