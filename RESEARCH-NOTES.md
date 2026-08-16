# Research Notes

Running record of research that informed implementation decisions. Newest section last.

The application spec is `~/code/nori/nori-skillsets-v2/spec.md`, with the design Q&A that
produced it at `~/code/nori/nori-skillsets-v2/transcript.md`. The v1 client at
`~/code/nori/nori-skillsets/` is the prior art this repo replaces.

---

## 2026-08-16 — Increment 1: scaffold, manifest model, cache paths, `new`/`list`/`dir`

### Environment

- Node `v22.20.0`, npm `10.9.3` on Linux.
- Latest published at time of research: commander `15.0.0`, zod `4.4.3`, vitest `4.1.10`,
  typescript `7.0.2`, semver `7.8.5`.

### Toolchain decisions

**commander `^14.0.3`, not `15.x`.** Commander 15.0.0 (2026-05-29) is ESM-only and declares
`engines: node >=22.12.0`. v1 ships `engines: node >=18`, and spec §14 requires v2 to keep the
published package name `nori-skillsets` so existing users upgrade in place — bumping the Node
floor to 22.12 inside a same-name upgrade would break them. 14.0.3 is dual CJS/ESM at
`node >=20`. We set `engines: node >=20`.

**TypeScript `^5.9.3`, not `7.0.2`.** TS 7.0.2 no longer auto-includes `@types/node`; the same
tsconfig that compiles clean on 5.9.3 fails on 7.0.2 with `TS2591: Cannot find name 'process'`.
We set `"types": ["node"]` explicitly anyway so the eventual 7.x bump is a no-op.

**No path aliases.** v1 uses `@/*` → `src/*`, which forces `tsc-alias` as a post-build step plus
a grep guard in `build.sh` because `tsc-alias` can silently no-op and produce a build that fails
at runtime with `ERR_MODULE_NOT_FOUND`. Under `module: nodenext` with relative `.js`-suffixed
imports, `tsc` alone is the whole build. Dropping aliases deletes that entire failure mode.

**Plain `tsc`, no bundler.** Deps are runtime `dependencies`; bundling buys nothing and
complicates stack traces. Two myths checked and rejected: `tsc` _does_ preserve a `#!` shebang on
line 1 (the banner-injection advice applies to bundlers only), and a `chmod +x` build step is
_not_ needed because npm chmods `bin` targets to 775 at install time.

### Validation: zod v4, replacing v1's ajv

v1 uses `ajv@8` + `ajv-formats`. Switching to `zod@^4.4.3`. Reasons, in order of weight:

1. **Error quality**, which is the whole game for a CLI whose consumer is an agent. On an
   identical broken manifest, ajv's `errorsText` produces `data/type must be equal to one of the
allowed values` — it never names the values (they are stranded in `params.allowedValues`) —
   and `data/dependencies must NOT have additional properties`, which never names the offending
   key. Zod's `z.prettifyError` names both, echoes the received value, and supports a custom
   `error` function per refinement so we can state the fix rather than leak a regex.
2. **Type inference.** ajv gives none; we would hand-maintain a `JSONSchemaType<Manifest>` that
   drifts from the interface. `z.infer` is free.
3. `z.toJSONSchema(M, { target: "draft-2020-12" })` regenerates JSON Schema from the zod schema,
   so a `$schema`-linked file for editor autocomplete stays possible without two sources of truth.
   This removes the only strong argument for staying on ajv.
4. Maintenance: `ajv-formats` last published 2024-03-30. zod 4.4.3 is 2026-05-04, zero deps,
   dual ESM+CJS.

Zod does not give line/column numbers in `nori.json`. If we want `nori.json:7:14` later, layer
`@humanwhocodes/momoa` or `jsonc-parser` and map `issue.path` onto the AST. Not needed yet.

Use `z.strictObject` everywhere so typo'd keys are caught. Zod names the offending key in the
message, which is enough to state the next action; the `unrecognized_keys` issue also exposes
`keys: string[]` if we ever want to Levenshtein it against the known key set, but that is not
needed while the key is already named.

### semver: `valid()` is not strict enough

`semver.valid()` normalizes rather than rejects. Verified truthy-but-wrong inputs:
`"v1.2.0"` → `"1.2.0"`, `" 1.2.0 "` → `"1.2.0"`, `"1.2.3+build"` → `"1.2.3"`. So
`if (semver.valid(s))` silently accepts and rewrites an author's string. The correct gate for an
exact version floor is identity:

```ts
semver.valid(s) === s;
```

Never enable `loose: true` on a hand-written manifest — it accepts `= v 2.1.5foo`.

`semver` ships no bundled types; add `@types/semver`.

**Floor resolution vs. version selection are two different steps** and the spec's "highest-wins"
language spans both. Floor resolution (spec §6.2) is Go-MVS-shaped max-of-minimums over the
layer graph — `semver.gt(floor, cur)` in one pass, no solver. Selecting what to install from
that floor is a separate decision with three candidate forms (`maxSatisfying(">=floor")`,
`minSatisfying(">=floor")`, or major-pinned `maxSatisfying(">=floor <major+1.0.0")`). Not needed
for this increment; flagged for the compile increment.

### Paths: `~/.nori/` with a `NORI_HOME` override

Surveyed npm, cargo, gh, uv. They disagree on layout but are **unanimous that every one has a
dedicated env-var override taking highest precedence** (`npm_config_cache`, `CARGO_HOME`,
`GH_CONFIG_DIR`, `UV_CACHE_DIR`). That is the non-negotiable part.

Rejected `env-paths`: it splits into `data`/`config`/`cache`/`log`, but `~/.nori/skillsets/` is
not a cache — it holds user-authored skillsets and is not safely regenerable — so mapping it
under `XDG_CACHE_HOME` invites cleanup tools to delete it. It also puts macOS config in
`~/Library/Preferences/<name>`, which is for `.plist` files and is the mapping the ecosystem is
actively migrating _away_ from (Atmos shipped a breaking change to `~/.config` on macOS citing
gh, git, kubectl, docker, terraform as precedent). And a single visible root is a feature for a
tool whose primary consumer is an agent.

So: single self-contained `~/.nori/` root (the cargo/`.rustup` model), override via `NORI_HOME`.

Two implementation notes that matter for test flakiness:

- Take `env` as a **parameter** defaulting to `process.env` rather than reading the global
  inside. Mutating global env is the failure mode that makes override-based suites flaky under
  parallel workers.
- `path.resolve` the override so a relative `NORI_HOME=./tmp` doesn't follow cwd around.

Note this differs from v1, which uses `NORI_GLOBAL_CONFIG` pointing at the _home_ directory and
derives `~/.nori` from it. `NORI_HOME` naming the `.nori` root directly matches `CARGO_HOME`.

### Name validation: hand-roll, don't use `validate-npm-package-name`

Read its source. It is **registry policy, not filesystem policy**: it bans `favicon.ico` and
`http` (irrelevant), while treating uppercase and `~'!()*` as _warnings only_ so
`validForOldPackages` stays true. It permits `@scope/name`, which contains a `/` and is directly
path-unsafe as a directory name. It says nothing about Windows reserved device names or trailing
dots/spaces. Its latest (`8.0.0`) also declares a hostile engine range
(`^22.22.2 || ^24.15.0 || >=26.0.0`).

Since the name becomes `~/.nori/skillsets/<name>/`, use one strict allowlist —
`/^[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?$/` — plus explicit checks for `.`/`..`, path separators,
Windows reserved device names (`con`, `prn`, `aux`, `nul`, `com[0-9]`, `lpt[0-9]`), and trailing
dot/space. Emit each failure as its own actionable line.

**Never trust the validator alone at the join site.** Belt-and-braces after resolving:

```ts
const dir = path.resolve(root, name);
if (dir !== path.join(root, name) || !dir.startsWith(root + path.sep)) throw ...
```

`env-paths@4` now depends on `is-safe-filename` for this, but that package is a purely lexical
traversal check — no reserved names, no trailing dots. Not worth a dependency.

### Atomic writes: hand-roll ~15 lines

Correct sequence, and the step most implementations skip: write temp **in the same directory**
(same filesystem, or `rename` fails `EXDEV`) → **`fsync` the file before closing** (otherwise you
rename a file whose contents haven't hit disk and get a truncated file after a crash, the worst
outcome) → `rename` over the target.

`write-file-atomic@8.0.0` does this correctly and serializes concurrent same-path writes, but
declares `engines: ^22.22.2 || ^24.15.0 || >=26.0.0`, which **excludes our Node 22.20.0**. `6.0.0`
is the last broadly-compatible pin. For a handful of small JSON manifests it isn't worth the
dependency; Node 21+ `fs.writeFile(tmp, data, { flush: true })` collapses the
open/write/sync/close block to one call. Skip the parent-directory fsync — Node has no direct
API, it throws `EISDIR`/`EPERM` on some platforms, and it only matters across hard power loss.

### CLI shape (commander specifics, all verified against a working prototype)

**Did-you-mean is built in.** `lib/suggestSimilar.js` implements optimal-string-alignment
Damerau-Levenshtein with `maxDistance = 3`, `minSimilarity = 0.4`, applied to unknown commands
(including aliases) and unknown long options. Quality matched `didyoumean2` on the same inputs.
So **no Levenshtein dependency is needed for the prose path**. `suggestSimilar` is not exported,
so structured `suggestions: []` inside `--json` output needs ~15 lines of our own; `leven@4.1.0`
(MIT, zero deps, 36 KB, ESM) is the pick if we want it. Avoid `didyoumean2` — 1.4 MB installed,
almost entirely `@babel/runtime`.

**Three non-obvious traps:**

1. `configureHelp` **leaks into subcommands**. `copyInheritedSettings` copies `_helpConfiguration`,
   `_outputConfiguration`, `_exitCallback`, and `_showSuggestionAfterError` to every command made
   via `.command()`. A naive `formatHelp: () => ROOT_HELP` makes `list --help` print root help.
   Branch on `cmd.parent === null` and delegate to `Help.prototype.formatHelp.call(helper, ...)`
   otherwise — reachable because `createHelp()` is `Object.assign(new Help(), configureHelp())`.
2. `.enablePositionalOptions()` makes options after a subcommand name belong to **that
   subcommand**, so a root-only `--json` fails as `unknown option '--json'` on `nori list --json`,
   which is how agents naturally write it. It is nonetheless **required**: without it,
   `nori new --version 1.2.0` triggers the root's own version flag instead of setting a manifest
   version. Resolution shipped: enable it, declare `--json` on every subcommand as well as the
   root, and read the JSON decision from raw argv so both orderings behave identically.
3. `--help` and `--version` **write their output before throwing** `CommanderError`. Handling the
   throw without accounting for this double-prints.

**Bare invocation.** Commander's default for a command with subcommands and no action handler is
`help({ error: true })` → stderr, **exit 1**. Wrong for an agent CLI. Intercept before parse and
call `outputHelp()` (stdout, exit 0). This matches `gh`; `npm` exits 1 and `docker` writes to
stderr.

**`Command.error()` always defaults to exit 1**, not 2, so `exitOverride()` is both the test-safety
mechanism _and_ the only place to remap usage errors. Usage-error codes to map:
`commander.unknownCommand`, `unknownOption`, `missingArgument`, `missingMandatoryOptionValue`,
`excessArguments`, `invalidArgument`, `optionMissingArgument`.

**Determinism in CI:** pin `getOutHelpWidth`/`getErrHelpWidth` to 80 and force
`getOutHasColors`/`getErrHasColors` to false, or help output wraps differently in CI vs. a local
TTY and commander 14+ may inject ANSI.

### Machine-readable output and exit codes

Measured locally rather than trusted to docs:

| tool     | unknown command                              | unknown flag | bare          | `--help`  |
| -------- | -------------------------------------------- | ------------ | ------------- | --------- |
| `gh`     | 1, stderr                                    | 1            | **0, stdout** | 0, stdout |
| `cargo`  | 101 + "a command with a similar name exists" | 1            | 0, stdout     | 0         |
| `docker` | 1                                            | 125          | 0, **stderr** | 0         |
| `npm`    | 1, on **stdout**                             | 1            | **1**, stdout | 0         |

`gh`'s documented scheme is 0 success / 1 error / 2 cancelled / 4 auth — note **2 is not "usage
error"** there, so 0/1/2 is a convention we adopt, not a universal.

npm is the clearest precedent for JSON errors, verified live: `npm view --json` with no
`package.json` emits `{"error":{"code","summary","detail"}}` on **stdout**, human text
simultaneously on stderr, exit 1. We adopt the same split with an `ok` discriminator.

There is npm-issue pushback (npm/cli#1109, #3844) arguing `--json` should exit 0 so output parses
cleanly. Rejected: always exit non-zero on failure _and_ emit valid JSON. Agents check the exit
code first.

Conventions consistent across clig.dev and the 2026 agent-CLI writeups: `--json` (not
`--format=json`); stdout is machine data only, stderr is all prose; suppress ANSI always;
**errors should enumerate the valid set** rather than just rejecting.

### Testing

Architecture that makes this testable: export `buildProgram(io)` (fresh `Command` per call —
commander state is mutable and leaks between `parse()` calls) and `run(argv, io): Promise<number>`
that never touches `process`. The bin entry is then five lines, and must use
`process.exitCode = code`, **not `process.exit(code)`**, which can truncate piped stdout.

Prefer in-process (~7 ms/test) over spawning (~50-100 ms), with injected IO rather than mocked
`process.stdout.write`. `parseAsync(argv, { from: "user" })` means "argv has no node/script
prefix".

Filesystem isolation: per-test `fs.mkdtemp` + `NORI_HOME` override. Per-test, not a shared
fixture dir — vitest runs files in parallel workers.

v1's suite requires `npm run build` to have run first because its CLI-surface tests `execSync` the
built artifact. That coupling is worth avoiding; keep the surface tests in-process and reserve
subprocess tests for the packaging contract (shebang, bin resolution, real exit code) once there
is something to publish.

Worth stealing from v1's `tests/setup.ts`: the **containment-break assertion** that snapshots
pre-existing pollution and throws in `afterAll` if a test created nori artifacts in the CWD. It
checks git-tracked status via `git ls-files` so working inside a repo that has nori installed
doesn't false-positive.

### v1 prior art worth carrying (and not)

**Carry:**

- `src/cli/features/agentTable.ts` — the capability matrix, one declarative row per agent, 13
  agents. Spec §6.6 says to keep it. Important correction to how it's usually described: it does
  **not** gate skills/subagents/commands per agent — those four are unconditional. What varies is
  directory naming/placement, plus `mcp`/`hooks`/`statusline`/`transcripts`, and the capability
  flags are _derived_ from the row rather than hand-written.
- `src/cli/features/agentNames.ts` — a zero-import leaf module holding `AGENT_NAMES`, existing
  purely to break an import cycle with `template.ts`. Preserve the split if v2 keeps template
  conditionals.
- `getHomeDir()`-style single-seam path indirection (`src/utils/home.ts`).
- `updateConfig`'s read-merge-write **corruption guard**: `loadConfig` reports absent,
  unparseable, and schema-invalid all as `null`, so a naive write silently destroys stored
  credentials. It refuses to write when the raw file carries auth that failed to load.

**Leave behind:** Firebase auth, analytics/install-lifecycle tracking, auto-update prompting,
profiles bucket migration, the `skills.json` legacy manifest (a second source of truth alongside
`nori.json.dependencies.skills`), and the `better-sqlite3` + `chokidar` watch daemon. Those
account for most of v1's dependency weight and all map to features the v2 verb list drops.

**v1 has no `--json` and no "learn more" pointer anywhere in `src/`.** Both are genuinely new.

### What the transcript settles, and what it does not

Mined `transcript.md` for detail beyond the spec. It is **less** specific than the spec on
`new`/`list`/`dir` — all three appear only in the verb-surface table (lines 1514-1525) and are
never discussed. Where it is more specific:

- **The IR definition, in the user's own words (line 1354):** "there are 'downloaded skillsets'
  that live at ~/.nori/skillsets and there are `compiled skillsets` that are agent specific and
  live at the project site... the local skillsets client loads an existing skillset from
  ~/.nori/skillsets (**which is stored in the intermediate representation, with template markers
  and so on**) and then templated and layered and put into the right folder location."
  So the cache holds agent-neutral source with template markers **unresolved**.
- **The cache is a published artifact, not a working tree (line 1139):** "~/.nori/skillsets/<name>
  should be the _published version_, i.e. what you'd get from an npm install. If you want to get
  the editable version, you git clone as normal." This explicitly rejects making the cache a git
  checkout.
- **`nori new` creates in the cache, not the project folder.** Line 1772 is the only statement
  resolving this: a skillset made with `nori new` / `init` / `fork` "lives in
  `~/.nori/skillsets/<name>`".
- **Dep refs survive materialization (line 1788):** "the materialized dep files are ignored on
  push, the refs are preserved" — the "ignored on push" clause is in the transcript but not the
  spec.
- **`owner` is write-once at creation (line 1565).**
- **The meta-skill's four required questions (line 1393):** "what's layered here, which layer owns
  this file, what did I change, and how do I push it back" — and it must be short, "because it's
  loaded into every session's context."
- **The "learn more" pointer is softer than spec §9 implies.** The user's only statement
  (line 1421): "We _could_ make it so that any **non-interactive** use of the tool automatically
  outputs the one liner to 'learn more'". Its text, destination, and stream are unspecified.
- **`--json` appears exactly once in the whole transcript** (line 1391), as an illustrative
  example inside a question, and is never adopted as a decided flag.
- **The `nori.json` field list is explicitly an unresolved residual**, flagged at lines 1612,
  1666, 1843, and 1981. Spec §3.1 is the writeup author's proposal, not a decision reached in
  conversation.
- **`nori config` is deferred to v1 wholesale (line 1407):** "Low stakes, existing behavior works,
  don't spend on it." But note Q21 moved "which skillsets are active in this folder" out of global
  config into the folder-local compiled manifest, because "global path tables rot the moment
  anyone moves or copies a directory." v1 stores `activeSkillset` in global config; v2 must not.

Genuinely open, to be decided by whoever implements them:

1. Whether `nori new` scaffolds anything beyond `nori.json`. v1 writes only `nori.json`; spec
   §2.1's unit tree shows `AGENTS.md` present, which argues for scaffolding it, but that is
   inference.
2. `list` output shape, and whether it lists layers (the line-1527 collapse mapping suggests
   layers belong to `status`).
3. The exact `~/.nori/skillsets/<name>` tree. Never drawn anywhere. v1's `parseSkillset` uses
   flat `skills/`/`subagents/`; the repo layout uses `inlined-skills/`/`inlined-subagents/`. That
   difference _is_ the "IR → repo layout" transform of spec §5.1 and is nowhere described.
4. Client behavior on a malformed local `nori.json`. Only org-repo CI validation is discussed;
   Principle 7 (best-effort) is the only applicable guidance.
5. The `personal/` / `public/` / `<org>/` bucket scheme is a significant part of v1's cache layout
   and identity model and is **absent from both spec and transcript**. Spec §2.1 says
   single-tenancy means no cross-org namespacing, which may mean buckets are dropped, but this is
   never stated.

### Decisions taken for increment 1

- Flat cache at `~/.nori/skillsets/<name>/`, **no buckets** — spec §2.1 removes cross-org
  namespacing, and reintroducing a namespace the spec deleted would be inventing semantics.
- `nori new` scaffolds `nori.json` + `AGENTS.md`, matching spec §2.1's unit tree. A skillset whose
  instruction file does not exist compiles to nothing, so the empty file is the useful default.
- Malformed local `nori.json`: `list` skips the entry and reports it on stderr rather than
  failing the whole listing (Principle 7, best-effort). No verb in this increment addresses a
  single unit by name, so there is no directly-addressed case to decide yet; revisit when
  `switch` lands.
- A unit is addressed by its **directory name**, which is what the cache guarantees is unique.
  When the manifest's `name` disagrees, the directory wins and the disagreement is not an error —
  a fork that has been renamed on disk but not yet in its manifest is a normal intermediate state.
- "learn more" pointer goes to **stderr**, so `list`'s line-per-entry stdout stays parseable —
  the transcript's own reason for treating a piped stdout as non-interactive.
- `--json` is adopted. The spec's demand for machine-readable output has to mean something
  concrete, and every 2026 agent-CLI source converges on `--json` as the spelling.
