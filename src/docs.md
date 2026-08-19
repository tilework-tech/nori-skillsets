# Noridoc: src

Path: @/src

### Overview

- All TypeScript for the `nori-skillsets` CLI, arranged in strictly one-directional layers: `cli/` → `commands/` → `core/`, with `testing/` as a test-only helper layer that drives `cli/` and builds fixtures through `core/`.
- The layering exists to keep the process boundary in exactly one place. Only [cli/bin.ts](cli/bin.ts) touches `process.argv`, the real streams, the working directory, or `process.exitCode`; everything below it receives what it needs as arguments.
- Tests live beside the code they exercise as `*.test.ts` and run in-process, so no build is needed to test; the only subprocesses in the suite are the ones where another program — `git`, the shell a generated completion script is meant to run under, or the stub agent that stands in for a coding agent in the assist tests — is itself the thing being checked.

### How it fits into the larger codebase

- `tsconfig.json` compiles this tree with `rootDir: src` / `outDir: dist`, so the on-disk layout here is mirrored exactly into the published package. **That mirroring is load-bearing twice over**: [core/pkg.ts](core/pkg.ts) resolves the install root and the package root by relative depth from `import.meta.url`, assuming `src/x/y.ts` becomes `dist/x/y.js`, so one expression answers identically under vitest and in an install. [cli/sourceLocation.ts](cli/sourceLocation.ts) builds "go read this file" pointers on top of it, and the compiler finds the package's bundled assets through the same seam.
- Imports are relative and carry an explicit `.js` extension because `module: nodenext` requires it. There are no path aliases, so `tsc` alone is the whole build.
- Future increments slot in as new `commands/` modules plus new `core/` primitives; the `cli/` layer only ever grows a command registration, at the root or nested under an existing one. The compile pipeline arrived this way and is the worked example: `core/` holds reading a cache entry, templating, merging a stack and writing the result, while [commands/stack.ts](commands/stack.ts) is the single module that sequences them and the only thing `cli/` had to learn about. The read-only inspection verbs and `init` then arrived as two more `commands/` modules over two more `core/` primitives — a drift pass and a reverse reader — without either the layering or the writer changing shape. The offline verbs after that needed no new `core/` primitive at all: copying a cache entry under a new name and reporting where a layer's source lives are both a new `commands/` module plus one registration, with the only `core/` change being a helper that stopped being private so both could share it. `completion` is the one verb whose input is the CLI rather than the user, and it slotted in the same way: a generator in `commands/` that declares the plain-data shape it consumes, a small reader in `cli/` that fills that shape in from the live commander program, and one more question — which command names does this package install — answered by the existing package-manifest seam in `core/`. `export` is the increment that added a `core/` primitive by _declining_ to reuse one: mapping a skillset onto a Claude plugin is pure in the same way merging a stack is, but the writer it pairs with is not the project writer, because the destination is a directory nori creates rather than a folder it co-owns — see [core/docs.md](core/docs.md).

```
        process.argv / stdout / stderr / process.env / process.cwd()
                        │
                 cli/bin.ts        (only file that touches `process`)
                        │  run(argv, io)
                 cli/run.ts        commander wiring (verbs may nest one or more
                        │          levels), exit codes, JSON-vs-prose
                        │  plain async calls, io.env and io.cwd threaded down
                 commands/*        one module per verb or verb family, each
                        │          function returning a result object
                 core/*            pure logic: locations, schemas, names,
                        │          agents, text transforms, fs
                        │
        ┌───────────────┴────────────────┐
        ▼                                ▼
  machine state                    project state
  $NORI_HOME/skillsets/<name>/     <project>/.nori/manifest.json plus the
  $NORI_HOME/config.json           compiled output it accounts for
```

### Core Implementation

- **`env` is a parameter, never a global read.** Every function that needs environment takes `env: NodeJS.ProcessEnv = process.env` and threads it down. The default keeps production call sites terse; the parameter is what lets parallel vitest workers each point at their own temp root without mutating shared `process.env`.
- **`run(argv, io)` is the single testable entry point.** It takes argv with no node/script prefix and returns an exit code; streams, env **and the working directory** arrive on the injected `Io`. Nothing below `cli/` calls `process.cwd()` — a compile takes an explicit project root, which `run` fills in from `--project` or from `io.cwd`. [testing/runCli.ts](testing/runCli.ts) drives that exact seam with string-collecting sinks.
- **There is no in-memory application state, no daemon, and no database.** State lives on disk in two places, and the split is deliberate. Machine state sits under `$NORI_HOME` — the skillset cache, re-derived by scanning on every invocation, and `config.json`, re-read on every invocation that needs it. Project state sits in the project folder at `.nori/manifest.json`, records what nori compiled into that folder plus the layer stack and target list that produced it, and takes an explicit root rather than an env so it travels with the directory across copies, worktrees and moves. Nothing is cached between invocations, so two concurrent runs cannot disagree about anything except through the filesystem itself.
- **Two artifacts outlive the process and live outside both state roots, and neither is tracked afterwards.** A generated completion script installed into a user's shell is a snapshot of the command tree, so it goes stale on upgrade and says so in its own header, and the only live dependency it keeps on the CLI is `list`'s stdout — bare names, one per line — which an already-installed script parses at completion time, making that stream a compatibility surface rather than a formatting choice. A plugin directory written by `export` is a one-way conversion of one cache entry into a foreign packaging format: nothing here records it, which is exactly why it is created outright and an existing destination is refused instead of merged into.
- **A compile is a pure function of (layer stack + cache + target list + the CLI's own bundled layer), re-run from scratch each time.** Nothing incremental is stored: the stack verbs re-read every layer out of the cache, recompute the whole desired state, and let the writer diff it against the manifest's recorded digests. That is why re-running any of them converges instead of accumulating. The bundled layer — the meta-skill that teaches an agent to drive this CLI — is the one input that comes from inside the installed package rather than from the user, so upgrading the CLI is itself a change to the desired state, and the next compile in a folder rewrites that one file and leaves the rest alone.
- **The same pipeline runs in two other directions, and both are built out of the same parts.** Adoption (`init`) inverts the agent table to fold a project's existing configuration into one cache entry and then compiles it straight back, so a folder ends up owned rather than merely copied; `init --assist` optionally delegates the fuzzy parts of adoption — naming, description, cross-target collision resolution — to a coding agent subprocess through `core/assist.ts`, which is the _only_ place in the CLI that starts another program. Inspection (`status`, `explain`) walks the manifest's claims with the writer's own comparison and changes nothing. Neither introduces a second idea of what nori owns.
- **Reads are re-done immediately before writes.** The config write path reloads the file inside the same call that renames the new one into place, rather than trusting a value the caller read earlier; the compile writer likewise loads the project manifest at the top of the run it is about to write, and aborts outright if that read fails. The alternative is the stale-snapshot clobber that repeatedly bit other agent CLIs.
- **Every write to a file the user co-owns is bounded by sentinels or by a recorded hash.** `core/blocks.ts` supplies the sentinel boundaries, `core/digest.ts` computes the hashes, `core/compiled.ts` records them, and `core/output.ts` is the single module that is allowed to act on either. Nothing else in the tree deletes or overwrites a file inside a user's project — `export` sits outside that sentence rather than being an exception to it, since it writes only inside a directory it created in the same call and refuses a destination that already exists, so it never meets a file it did not write. The inspection verbs re-run exactly those comparisons through the same digest module and write nothing, so a reader can never disagree with the compiler about what has drifted.
- The `--json` decision is made from raw argv before parsing, so it applies uniformly to successes, command failures, and commander usage errors; once parsing succeeds, the option commander actually resolved supersedes that guess.

### Things to Know

- The one-directional rule is a real invariant, not a style preference: `core/` importing from `commands/` or `commands/` importing from `cli/` would drag stream and argv concerns into pure logic and break the in-process test strategy. It decides where types live as well as where code lives — the command-tree shape the completion generator consumes is declared in `commands/` and imported _upward_ into `cli/`, so the generator never sees commander. The one production-code place the direction looks inverted is that `cli/run.ts` exports `buildProgram`, which is a value `cli/` hands to a command about itself, not an import going the wrong way; a test that has to ask the real CLI what it registers is the only other crossing.
- `no-console` is an eslint error across this tree. Output goes through the injected `Io`, which is what makes stream assertions possible at all.
- `noUncheckedIndexedAccess` is on, so indexed reads are `T | undefined` and tests routinely assert-then-cast; that is expected, not sloppiness.
- Nothing in `src/` reads `~/.nori` implicitly. If a new module needs the cache or the settings file it must take `env` and go through [core/paths.ts](core/paths.ts), or the containment guard in [testing/setup.ts](testing/setup.ts) will fail the whole run. That guard watches the real nori home only — project-scoped writes are contained instead by the writer's own root check, so a test of compiled output has to supply its own throwaway project root, and the CLI test driver defaults `io.cwd` to a disposable temp directory so a forgotten `--project` cannot compile into this checkout.

Created and maintained by Nori.
