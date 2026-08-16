# Noridoc: src

Path: @/src

### Overview

- All TypeScript for the `nori-skillsets` CLI, arranged in strictly one-directional layers: `cli/` → `commands/` → `core/`, with `testing/` as a test-only helper layer that reaches into `cli/`.
- The layering exists to keep the process boundary in exactly one place. Only [cli/bin.ts](cli/bin.ts) touches `process.argv`, the real streams, or `process.exitCode`; everything below it receives what it needs as arguments.
- Tests live beside the code they exercise as `*.test.ts` and run in-process, so no build is needed to test.

### How it fits into the larger codebase

- `tsconfig.json` compiles this tree with `rootDir: src` / `outDir: dist`, so the on-disk layout here is mirrored exactly into the published package. That mirroring is load-bearing: [cli/sourceLocation.ts](cli/sourceLocation.ts) computes "go read this file" pointers from `import.meta.url` and assumes `src/x/y.ts` becomes `dist/x/y.js`.
- Imports are relative and carry an explicit `.js` extension because `module: nodenext` requires it. There are no path aliases, so `tsc` alone is the whole build.
- Future increments (compile/`switch`/`layer`, then the networked verbs) slot in as new `commands/` modules plus new `core/` primitives; the `cli/` layer only ever grows a subcommand registration.

```
        process.argv / stdout / stderr / process.env
                        │
                 cli/bin.ts        (only file that touches `process`)
                        │  run(argv, io)
                 cli/run.ts        commander wiring, exit codes, JSON-vs-prose
                        │  plain async calls, io.env threaded down
                 commands/*        one module per verb, returns a result object
                        │
                 core/*            pure logic: paths, manifest, names, fs
                        │
                    filesystem: $NORI_HOME/skillsets/<name>/
```

### Core Implementation

- **`env` is a parameter, never a global read.** Every function that needs environment takes `env: NodeJS.ProcessEnv = process.env` and threads it down. The default keeps production call sites terse; the parameter is what lets parallel vitest workers each point at their own temp root without mutating shared `process.env`.
- **`run(argv, io)` is the single testable entry point.** It takes argv with no node/script prefix and returns an exit code; streams and env arrive on the injected `Io`. [testing/runCli.ts](testing/runCli.ts) drives that exact seam with string-collecting sinks.
- There is no in-memory application state and no database. The only state is the filesystem cache under `$NORI_HOME/skillsets/`, re-derived by scanning on every invocation.
- The `--json` decision is made from raw argv before parsing, so it applies uniformly to successes, command failures, and commander usage errors.

### Things to Know

- The one-directional rule is a real invariant, not a style preference: `core/` importing from `commands/` or `commands/` importing from `cli/` would drag stream and argv concerns into pure logic and break the in-process test strategy.
- `no-console` is an eslint error across this tree. Output goes through the injected `Io`, which is what makes stream assertions possible at all.
- `noUncheckedIndexedAccess` is on, so indexed reads are `T | undefined` and tests routinely assert-then-cast; that is expected, not sloppiness.
- Nothing in `src/` reads `~/.nori` implicitly. If a new module needs the cache it must take `env` and go through [core/paths.ts](core/paths.ts), or the containment guard in [testing/setup.ts](testing/setup.ts) will fail the whole run.

Created and maintained by Nori.
