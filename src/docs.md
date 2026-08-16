# Noridoc: src

Path: @/src

### Overview

- All TypeScript for the `nori-skillsets` CLI, arranged in strictly one-directional layers: `cli/` → `commands/` → `core/`, with `testing/` as a test-only helper layer that reaches into `cli/`.
- The layering exists to keep the process boundary in exactly one place. Only [cli/bin.ts](cli/bin.ts) touches `process.argv`, the real streams, or `process.exitCode`; everything below it receives what it needs as arguments.
- Tests live beside the code they exercise as `*.test.ts` and run in-process, so no build is needed to test.

### How it fits into the larger codebase

- `tsconfig.json` compiles this tree with `rootDir: src` / `outDir: dist`, so the on-disk layout here is mirrored exactly into the published package. That mirroring is load-bearing: [cli/sourceLocation.ts](cli/sourceLocation.ts) computes "go read this file" pointers from `import.meta.url` and assumes `src/x/y.ts` becomes `dist/x/y.js`.
- Imports are relative and carry an explicit `.js` extension because `module: nodenext` requires it. There are no path aliases, so `tsc` alone is the whole build.
- Future increments slot in as new `commands/` modules plus new `core/` primitives; the `cli/` layer only ever grows a command registration, at the root or nested under an existing one. The compile pipeline is arriving this way: its write half already exists in `core/` (managed blocks, the compiled manifest, and the writer that applies both), and `switch`/`layer`/`clear` will be the `commands/` modules that compute a desired state and hand it down.

```
        process.argv / stdout / stderr / process.env
                        │
                 cli/bin.ts        (only file that touches `process`)
                        │  run(argv, io)
                 cli/run.ts        commander wiring (verbs may nest one or more
                        │          levels), exit codes, JSON-vs-prose
                        │  plain async calls, io.env threaded down
                 commands/*        one module per verb or verb family, each
                        │          function returning a result object
                 core/*            pure logic: locations, schemas, names,
                        │          agents, text transforms, fs
                        │
        ┌───────────────┴────────────────┐
        ▼                                ▼
  machine state                    project state
  $NORI_HOME/skillsets/<name>/     <cwd>/.nori/manifest.json plus the
  $NORI_HOME/config.json           compiled output it accounts for
```

### Core Implementation

- **`env` is a parameter, never a global read.** Every function that needs environment takes `env: NodeJS.ProcessEnv = process.env` and threads it down. The default keeps production call sites terse; the parameter is what lets parallel vitest workers each point at their own temp root without mutating shared `process.env`.
- **`run(argv, io)` is the single testable entry point.** It takes argv with no node/script prefix and returns an exit code; streams and env arrive on the injected `Io`. [testing/runCli.ts](testing/runCli.ts) drives that exact seam with string-collecting sinks.
- **There is no in-memory application state, no daemon, and no database.** State lives on disk in two places, and the split is deliberate. Machine state sits under `$NORI_HOME` — the skillset cache, re-derived by scanning on every invocation, and `config.json`, re-read on every invocation that needs it. Project state sits in the project folder at `.nori/manifest.json`, records what nori compiled into that folder, and takes an explicit root rather than an env so it travels with the directory across copies, worktrees and moves. Nothing is cached between invocations, so two concurrent runs cannot disagree about anything except through the filesystem itself.
- **Reads are re-done immediately before writes.** The config write path reloads the file inside the same call that renames the new one into place, rather than trusting a value the caller read earlier; the compile writer likewise loads the project manifest at the top of the run it is about to write, and aborts outright if that read fails. The alternative is the stale-snapshot clobber that repeatedly bit other agent CLIs.
- **Every write to a file the user co-owns is bounded by sentinels or by a recorded hash.** `core/blocks.ts` supplies the sentinel boundaries, `core/compiled.ts` supplies the hashes, and `core/output.ts` is the single module that is allowed to act on either. Nothing else in the tree deletes or overwrites a file inside a user's project.
- The `--json` decision is made from raw argv before parsing, so it applies uniformly to successes, command failures, and commander usage errors; once parsing succeeds, the option commander actually resolved supersedes that guess.

### Things to Know

- The one-directional rule is a real invariant, not a style preference: `core/` importing from `commands/` or `commands/` importing from `cli/` would drag stream and argv concerns into pure logic and break the in-process test strategy.
- `no-console` is an eslint error across this tree. Output goes through the injected `Io`, which is what makes stream assertions possible at all.
- `noUncheckedIndexedAccess` is on, so indexed reads are `T | undefined` and tests routinely assert-then-cast; that is expected, not sloppiness.
- Nothing in `src/` reads `~/.nori` implicitly. If a new module needs the cache or the settings file it must take `env` and go through [core/paths.ts](core/paths.ts), or the containment guard in [testing/setup.ts](testing/setup.ts) will fail the whole run. That guard watches the real nori home only — project-scoped writes are contained instead by the writer's own root check, so a test of compiled output has to supply its own throwaway project root.

Created and maintained by Nori.
