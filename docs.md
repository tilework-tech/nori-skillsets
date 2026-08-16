# Noridoc: nori-skillsets-v2

Path: @/

### Overview

- Ships `nori-skillsets`, the local CLI that manages skillsets on a developer's machine and (as later increments land) compiles them into whatever coding agent a project actually reads. It is a from-scratch rewrite of the v1 client at `~/code/nori/nori-skillsets`, published under the same npm package name so existing installs upgrade in place.
- The primary consumer of this CLI is a coding agent, not a human: no colors, spinners, or prompts; every parameter is a flag; stdout carries data and stderr carries prose; `--json` yields one machine-readable document per invocation.
- This increment covers the offline half of the verb surface — the verbs that need neither the registrar nor the compiler. The spec's build order (§14, "the client's local half first") is why.

### How it fits into the larger codebase

- The authoritative design document is `~/code/nori/nori-skillsets-v2/spec.md` (the design Q&A that produced it is `transcript.md` alongside it). `nori.json`'s field list is spec §3.1; the verb surface and the "learn more" pointer are §9; the exit-code and machine-output posture derive from Principles 6 and 7.
- [RESEARCH-NOTES.md](RESEARCH-NOTES.md) is the running record of _why_ the non-obvious choices were made — dependency pins, the rejection of `env-paths` / `validate-npm-package-name` / `write-file-atomic`, measured CLI-convention comparisons, and what v1 prior art is worth carrying. Read it before changing a decision it covers.
- The companion service is the registrar (`nori-registrar-v2`, separate repo). Nothing here talks to it yet; the cache this repo owns is the handoff point — `download`/`clone` will populate the same `~/.nori/skillsets/` tree that `list` already reads.
- Relative to v1: the cache moved from `~/.nori/profiles/` (with `personal/`, `public/`, `<org>/` buckets) to a flat `~/.nori/skillsets/`, and the test/relocation override is `NORI_HOME` (naming the `.nori` root, like `CARGO_HOME`) rather than v1's `NORI_GLOBAL_CONFIG` (which named the home directory). v2 deliberately ignores the v1 variable and never reads, moves, or deletes the v1 directory; there is no client-side migration.
- `~/.nori/skillsets/<name>/` holds the _published_ form of a unit in the agent-neutral intermediate representation — template markers unresolved. It is not a git checkout and not a working tree; editing happens in a normal clone elsewhere.

### Core Implementation

- Source lives under [src/](src/docs.md) in three strictly one-directional layers, `cli/` → `commands/` → `core/`, plus a test-only `testing/` layer. See the per-folder noridocs for each.
- Build is plain `tsc` into `dist/`, nothing else. Module mode is `nodenext` with relative `.js`-suffixed imports and **no path aliases**, which is what removes v1's `tsc-alias` post-build step and its silent-no-op failure mode.
- `package.json` exposes three bin aliases (`nori-skillsets`, `nori-skillset`, `sks`) all pointing at the compiled `dist/cli/bin.js`, and publishes only `dist`.
- Tests are vitest, run entirely in-process against `src/` — no build step required, in contrast to v1's suite which `execSync`'d the built artifact. `vitest.config.ts` wires the containment guard in [src/testing/setup.ts](src/testing/setup.ts) as a global setup file.
- Runtime dependencies are deliberately three: `commander` (CLI parsing, plus its built-in Damerau-Levenshtein did-you-mean), `zod` (manifest schema and error prettification), `semver` (exact-version gate).

### Things to Know

- **Exit codes are `0` success, `1` the command failed, `2` bad usage.** A failing `--json` invocation emits valid JSON on stdout _and_ still exits non-zero; agents are expected to check the exit code first.
- **Dependency versions are pinned below latest on purpose.** commander is held at `^14` because 15.x is ESM-only and raises the Node floor to 22.12, which would break existing users of the same package name; TypeScript is held at `^5.9` because 7.x stops auto-including `@types/node`. `engines` is `node >=20`.
- The `.claude/` directory is harness-managed and is excluded from prettier; do not reformat or hand-edit it.
- `dist/` is gitignored but may exist locally from a previous `npm run build`; it is stale output, never a source of truth.
- Per-increment decisions are appended to [RESEARCH-NOTES.md](RESEARCH-NOTES.md) newest-section-last; [README.md](README.md) is the user-facing surface and states the cache location, the `NORI_HOME` override, and the v1 upgrade story.

Created and maintained by Nori.
