# Noridoc: testing

Path: @/src/testing

### Overview

- Test-only helpers, shipped inside `src/` so they compile and type-check with everything else: a per-test throwaway nori home, an in-process CLI driver, and a global containment guard.
- These three modules are what make the suite hermetic — no shared fixture directory, no mutated `process.env`, no build step, no subprocesses.
- Nothing in `cli/`, `commands/`, or `core/` imports from here; the dependency runs the other way.

### How it fits into the larger codebase

- [tmpHome.ts](tmpHome.ts) produces a `mkdtemp` directory plus an env object containing only `NORI_HOME`. Tests pass that env explicitly into the code under test, which is the concrete payoff of the "`env` is a parameter" invariant described in [src/docs.md](../docs.md).
- [runCli.ts](runCli.ts) calls [cli/run.ts](../cli/run.ts) with string-collecting sinks, so CLI-surface tests exercise the real commander program, the real help text, and the real exit code without spawning anything. It also exports a helper that splits stdout into non-empty lines — the same parse an agent or a shell completion script would do.
- [setup.ts](setup.ts) is registered as vitest's global setup file in `vitest.config.ts`, so it applies to every test file automatically.

### Core Implementation

- `makeTmpHome()` returns `{ home, env, cleanup }`. `home` is the `.nori` root itself (not a fake user home), matching what `NORI_HOME` names. Tests create it in `beforeEach` and `cleanup()` it in `afterEach`.
- The env object deliberately carries _only_ the override. Inheriting the real environment would let an ambient variable change behavior between machines.
- `runCli(argv, env)` returns `{ exitCode, stdout, stderr }`, mirroring what `bin.ts` would have produced. Assertions on which stream carried what are therefore assertions about the real product behavior.
- [tmpHome.ts](tmpHome.ts) also carries the small filesystem predicates the suite needs: a sorted directory listing that treats a missing directory as empty, and a guard for whether file permissions can deny this process at all. The latter exists because root bypasses the permission bits, so a `chmod`-based test of an unwritable home would pass without ever reaching the failure path it claims to cover; tests that induce `EACCES` skip themselves when it returns false.
- `setup.ts` snapshots a recursive listing of the real `~/.nori` at module load and re-snapshots in `afterAll`, throwing a loud `CONTAINMENT BREAK` error if the two differ. A missing real home snapshots as empty, so the guard is a no-op on a machine that has never run nori.

### Things to Know

- **Per-test temp roots, not a shared fixture directory.** Vitest runs test files in parallel workers; a shared root or a mutated `process.env` is the classic source of flakiness in override-based suites.
- The containment guard exists because an implementation that _ignores_ the `NORI_HOME` override would otherwise scribble on the developer's own skillsets and nothing else in the suite would notice. It catches the failure the temp-home pattern cannot catch by itself.
- The guard runs per test _file_ (each worker loads the setup file), so it detects pollution but attributes it only to the file that ran, not to a specific test.
- Subprocess tests are deliberately absent. v1's suite required `npm run build` before `npm test` because its CLI tests `execSync`'d the built artifact; spawning is also roughly an order of magnitude slower per test. Subprocess coverage is reserved for the packaging contract — shebang, bin resolution, real process exit code — once there is something to publish.
- These modules are compiled into `dist/` along with everything else; they are harmless there but are not part of the public surface.

Created and maintained by Nori.
