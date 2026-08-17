# Noridoc: testing

Path: @/src/testing

### Overview

- Test-only helpers, shipped inside `src/` so they compile and type-check with everything else: per-test throwaway directories (a nori home and a project root), builders that put a cache entry or a project's agent configuration on disk, an in-process CLI driver, and a global containment guard.
- These modules are what make the suite hermetic — no shared fixture directory, no mutated `process.env`, no build step, no subprocesses.
- Nothing in `cli/`, `commands/`, or `core/` imports from here; the dependency runs the other way.

### How it fits into the larger codebase

- [tmpHome.ts](tmpHome.ts) produces a `mkdtemp` directory plus an env object containing only `NORI_HOME`. Tests pass that env explicitly into the code under test, which is the concrete payoff of the "`env` is a parameter" invariant described in [src/docs.md](../docs.md).
- It also produces a throwaway **project** root, which is a different shape of isolation for a different half of the codebase: compiled output is folder-local and reads nothing from `NORI_HOME`, so a test of the writer in [core/output.ts](../core/output.ts) needs a directory to be pointed at rather than an env to inherit.
- [skillsets.ts](skillsets.ts) writes a cache entry directly, in the tree layout [core/skillset.ts](../core/skillset.ts) reads. It is the fixture the whole compile pipeline is tested through, and it exists because `download` — the verb that will eventually produce that tree — does not, and because a test needs to describe entries no verb could produce anyway: a materialized dependency, a damaged unit manifest, a legacy `CLAUDE.md`, a skill shipping reference files.
- [projects.ts](projects.ts) is the counterpart on the other side of the pipeline: it writes agent configuration into a project directory the way a person would have, which is what the adoption path in [core/adopt.ts](../core/adopt.ts) reads. The material is written directly rather than produced by compiling a skillset, because the whole point of what is under test is that nori did **not** produce it. It also supplies the whole-tree listing and content snapshot that let a test assert a run changed nothing.
- [runCli.ts](runCli.ts) calls [cli/run.ts](../cli/run.ts) with string-collecting sinks, so CLI-surface tests exercise the real commander program, the real help text, and the real exit code without spawning anything. It supplies `cwd` as well as `env`, because the `Io` the CLI takes carries both, and the `cwd` it supplies is disposable — see Things to Know. It also exports a helper that splits stdout into non-empty lines — the same parse an agent or a shell completion script would do.
- [setup.ts](setup.ts) is registered as vitest's global setup file in `vitest.config.ts`, so it applies to every test file automatically.

### Core Implementation

- `makeTmpHome()` returns `{ home, env, cleanup }`. `home` is the `.nori` root itself (not a fake user home), matching what `NORI_HOME` names. `makeTmpProject()` is its counterpart, returning `{ root, cleanup }` with no env at all. Tests create either in `beforeEach` and `cleanup()` in `afterEach`.
- The env object deliberately carries _only_ the override. Inheriting the real environment would let an ambient variable change behavior between machines.
- `writeSkillset(tmp, name, spec)` builds a cache entry under that temp home and returns its directory. The spec names each tree separately — authored versus materialized skills and subagents, commands, dependency floors, a raw `nori.json` for manifests no writer would produce, and an escape hatch for arbitrary extra files — so a test states what it needs rather than spelling the cache layout out again.
- `runCli(argv, env)` returns `{ exitCode, stdout, stderr }`, mirroring what `bin.ts` would have produced. Assertions on which stream carried what are therefore assertions about the real product behavior.
- [tmpHome.ts](tmpHome.ts) also carries the small filesystem predicates the suite needs: a sorted directory listing that treats a missing directory as empty, and a guard for whether file permissions can deny this process at all. The latter exists because root bypasses the permission bits, so a `chmod`-based test of an unwritable home would pass without ever reaching the failure path it claims to cover; tests that induce `EACCES` skip themselves when it returns false.
- `setup.ts` snapshots a recursive listing of the real `~/.nori` at module load and re-snapshots in `afterAll`, throwing a loud `CONTAINMENT BREAK` error if the two differ. A missing real home snapshots as empty, so the guard is a no-op on a machine that has never run nori.

### Things to Know

- **Per-test temp roots, not a shared fixture directory.** Vitest runs test files in parallel workers; a shared root or a mutated `process.env` is the classic source of flakiness in override-based suites.
- The containment guard exists because an implementation that _ignores_ the `NORI_HOME` override would otherwise scribble on the developer's own skillsets and nothing else in the suite would notice. It catches the failure the temp-home pattern cannot catch by itself.
- The guard runs per test _file_ (each worker loads the setup file), so it detects pollution but attributes it only to the file that ran, not to a specific test.
- **The guard covers `~/.nori` and nothing else.** Compiled output is written into a project root that is passed in as an argument, so there is no ambient location for it to escape to and no override for an implementation to ignore; containment there is the writer's own root check, exercised by its own tests.
- **`runCli` hands the CLI a fresh `mkdtemp` directory as `cwd`, not the real `process.cwd()`.** A compile verb defaults its project root to `cwd` when `--project` is absent, and under vitest the real one is this checkout — which has a genuine `.claude/skills/`, so the first test that forgot the flag would compile into the repository and the next `clear` would start deleting from it. The containment guard watches `~/.nori` and would not see any of that. A test that wants to _assert_ on compiled output still passes `--project` at its own throwaway root, since the default directory is not handed back to the caller.
- Subprocess tests are deliberately absent. v1's suite required `npm run build` before `npm test` because its CLI tests `execSync`'d the built artifact; spawning is also roughly an order of magnitude slower per test. Subprocess coverage is reserved for the packaging contract — shebang, bin resolution, real process exit code — once there is something to publish.
- These modules are compiled into `dist/` along with everything else; they are harmless there but are not part of the public surface.

Created and maintained by Nori.
