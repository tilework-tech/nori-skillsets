# Noridoc: commands

Path: @/src/commands

### Overview

- Orchestrates repository configuration, cloning, compilation, adoption, and inspection.
- Public command registration is owned by [the CLI](../cli/run.ts); internal helpers do not imply public verbs.

### How it fits into the larger codebase

- [stack.ts](stack.ts) prepares inputs through [gitSource.ts](../core/gitSource.ts), compiles through [compile.ts](../core/compile.ts), and applies results through [output.ts](../core/output.ts).
- [clone.ts](clone.ts) performs ordinary Git clone with optional registrar discovery; its scoped credential configuration comes from [gitRemote.ts](../core/gitRemote.ts), the same source published reads use. [config.ts](config.ts) preserves the global agent configuration interface and accepts a Git URL or checkout path for `repository`.

### Core Implementation

- Named layering appends only absent names. Bare layering refreshes in recorded order. The whole requested source stack is prepared before output writes.
- The compiler receives the checkout's `skillsets/` folder as its template source directory, or none when the repository is a Git URL.
- Individual removal loads remaining inputs from saved project snapshots, preserving applied versions and local previews without source access. Complete removal sends an empty desired output set directly to the ownership writer; it does not resolve agents, configuration, or sources. Absent selections are no-ops.
- [init.ts](init.ts) captures authored project configuration into the selected checkout's `skillsets/<name>` (captured skills under `skills/`, subagents under `agents/`), refuses an existing unit, and applies the result locally. It refuses a Git URL repository because it must write into a checkout. It checks agent directories and instruction paths for project containment before capture, excludes managed output, and restores instruction prose if application cannot put it back.
- [inspect.ts](inspect.ts) reports applied source modes, repository identity, ownership, and drift using project state and output only.

### Things to Know

- Clone refuses an existing destination and only cleans up a destination it created. It does not redirect configured projects.
- Config login/logout use the existing credential store independently of agent selection. Environment credential overrides remain effective after stored logout.
- Legacy projects can be inspected and safely cleared with `unlayer --all`; source-dependent operations provide explicit migration guidance. Individual removal requires snapshots.
- Compile refusals are per-path outcomes. They do not mean every desired path was written, and must remain visible to callers.

Created and maintained by Nori.
