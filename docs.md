# Noridoc: nori-skillsets-v2

Path: @/

### Overview

- Ships `nori-skillsets`, the local CLI that manages skillsets on a developer's machine and compiles them into whatever coding agent a project actually reads. It is a from-scratch rewrite of the v1 client at `~/code/nori/nori-skillsets`, published under the same npm package name so existing installs upgrade in place.
- The primary consumer of this CLI is a coding agent, not a human: no colors, spinners, or prompts; every parameter is a flag; stdout carries data and stderr carries prose; `--json` yields one machine-readable document per invocation.
- The verb surface arrives in increments, local half first (spec §14): the cache verbs that need neither registrar nor compiler, the target-selection layer — `config` and the agent capability table — that spec §6.6 makes a precondition for compiling anything, then the compile pipeline itself driven end to end by the stack verbs, and now the two directions that hang off it — read-only inspection, and adoption of a folder's existing agent configuration. Everything remote-shaped still waits on the registrar.

### How it fits into the larger codebase

- The authoritative design document is `~/code/nori/nori-skillsets-v2/spec.md` (the design Q&A that produced it is `transcript.md` alongside it). `nori.json`'s field list is spec §3.1; the verb surface and the "learn more" pointer are §9; the exit-code and machine-output posture derive from Principles 6 and 7.
- [RESEARCH-NOTES.md](RESEARCH-NOTES.md) is the running record of _why_ the non-obvious choices were made — dependency pins, the rejections of candidate libraries, measured CLI-convention comparisons, per-agent vendor-doc findings behind the capability table, and what v1 prior art is worth carrying. Read it before changing a decision it covers.
- The companion service is the registrar (`nori-registrar-v2`, separate repo). Nothing here talks to it yet; the cache this repo owns is the handoff point — `download`/`clone` will populate the same `~/.nori/skillsets/<name>/` tree that `list` scans and that the compiler now reads, whose layout this client fixes: the org-repo layout of spec §2.1 plus top-level `skills/` and `subagents/` trees holding materialized dependencies.
- Relative to v1: the cache moved from `~/.nori/profiles/` (with `personal/`, `public/`, `<org>/` buckets) to a flat `~/.nori/skillsets/`, the settings file moved from `~/.nori-config.json` into the root at `~/.nori/config.json`, and the test/relocation override is `NORI_HOME` (naming the `.nori` root, like `CARGO_HOME`) rather than v1's `NORI_GLOBAL_CONFIG` (which named the home directory). v2 deliberately ignores the v1 variable and never reads, moves, or deletes the v1 directory or its config; there is no client-side migration.
- **State lives in exactly two places, and the split is a design decision rather than an accident.** Everything nori owns _on a machine_ is under one root that a single override isolates. Everything nori owns _in a project_ is inside that project, because spec §3.4 requires it to survive `cp -r`, a new worktree, and a moved checkout — a global path table keyed on an absolute path answers for the wrong directory the moment any of those happen.

```
  $NORI_HOME (default ~/.nori)          <project>/
  ├── config.json    machine-wide       ├── .nori/
  │                  settings           │   ├── manifest.json  what nori compiled here
  └── skillsets/<name>/  one unit,      │   └── .gitignore     "*", so the state ignores itself
      nori.json + instruction file      ├── CLAUDE.md, .claude/skills/**
                                        │     the compiled output the manifest accounts for
                                        └── .gitignore   the user's own, committed, carrying
                                              one nori block listing what nori owns outright
```

- `~/.nori/skillsets/<name>/` holds the _published_ form of a unit in the agent-neutral intermediate representation — template markers unresolved, which is what lets one cached copy compile for every target. It is not a git checkout and not a working tree; editing happens in a normal clone elsewhere.
- **Which agents get compiled for is a stored choice, never a guess.** Spec §6.6 bans auto-detection by directory presence (`.claude/` may be nori's own prior output), so the compile pipeline reads its target list from an explicit flag, then the folder's own manifest, then config — and from nothing else.
- **The layer stack is folder-local too, and lives in that same compiled manifest.** No global "active skillset" key exists: v1 kept one and then needed three separate mechanisms to stop directory-scoped operations mutating it. `switch`, `layer` and `unlayer` all read it, rewrite it, and recompile from scratch, so re-running any of them converges rather than accumulating. `clear` removes the compiled files while leaving the stack and the target list recorded, which is what makes `switch` with no arguments a restore; `clear --purge` is the one verb that forgets them.
- **Nori deletes only files its own manifest says nori wrote** (spec §6.3), and refuses to clobber anything edited since it wrote it (spec §6.4). Files nori created are owned outright; files the user co-owns get one delimited block per layer instead. That is the whole coexistence contract, and it is enforced in one module — see [src/core/](src/core/docs.md). The same record answers "what is compiled here, and has anything changed underneath me" for free, which is what the inspection verbs are.
- **Ownership is read back from three places and from nothing else**: the compiled manifest, the managed-block sentinels inside a shared file, and the one nori block in the project's committed `.gitignore`. There is deliberately no marker written inside an owned file. The ignore block matters beyond ignoring: it is the only one of the three that survives a fresh clone of a repository whose compiled output was force-added, since `.nori/` is not committed — which is what stops adoption from taking nori's own output back into a new skillset.

### Core Implementation

- Source lives under [src/](src/docs.md) in three strictly one-directional layers, `cli/` → `commands/` → `core/`, plus a test-only `testing/` layer. See the per-folder noridocs for each.
- Build is plain `tsc` into `dist/`, nothing else. Module mode is `nodenext` with relative `.js`-suffixed imports and **no path aliases**, which is what removes v1's `tsc-alias` post-build step and its silent-no-op failure mode.
- `package.json` exposes three bin aliases (`nori-skillsets`, `nori-skillset`, `sks`) all pointing at the compiled `dist/cli/bin.js`, and publishes only `dist`.
- Tests are vitest, run entirely in-process against `src/` — no build step required, in contrast to v1's suite which `execSync`'d the built artifact. `vitest.config.ts` wires the containment guard in [src/testing/setup.ts](src/testing/setup.ts) as a global setup file.
- Runtime dependencies are deliberately three: `commander` (CLI parsing, plus its built-in did-you-mean for unknown commands and flags), `zod` (schemas for every JSON file this tool reads, and error prettification), `semver` (exact-version gate). Did-you-mean for rejected _values_, which commander never sees, is a small in-tree implementation rather than a fourth dependency.

### Things to Know

- **Exit codes are `0` success, `1` the command failed, `2` bad usage**, and the line between 1 and 2 is drawn by whether the CLI could have enumerated the accepted inputs up front. An unknown command, flag, config key, or agent name is a `2`; a free-form input that failed validation, a name collision, or a config file that could not be read is a `1`. Precision beyond that lives in the error `code` string rather than in new numbers, because git's organically grown codes have collided. A failing `--json` invocation emits valid JSON on stdout _and_ still exits non-zero; agents are expected to check the exit code first. A path the compiler _refused_ to overwrite is not a failure at all — it is edit detection working — so it is reported on stderr and in the JSON payload while the run still exits `0`.
- **Dependency versions are pinned below latest on purpose.** commander is held at `^14` because 15.x is ESM-only and raises the Node floor to 22.12, which would break existing users of the same package name; TypeScript is held at `^5.9` because 7.x stops auto-including `@types/node`. `engines` is `node >=20.10.0`, the floor at which `fs.writeFile`'s `flush` option stops being silently ignored — which the atomic write depends on.
- The `.claude/` directory is harness-managed and is excluded from prettier; do not reformat or hand-edit it.
- `dist/` is gitignored but may exist locally from a previous `npm run build`; it is stale output, never a source of truth.
- Per-increment decisions are appended to [RESEARCH-NOTES.md](RESEARCH-NOTES.md) newest-section-last; [README.md](README.md) is the user-facing surface and states the cache location, the `NORI_HOME` override, and the v1 upgrade story.

Created and maintained by Nori.
