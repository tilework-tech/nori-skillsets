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

---

## 2026-08-16 — Increment 2: agent capability table and the `config` verb

Spec §6.6 gates the whole compile pipeline on this: "Agents are chosen explicitly via `nori config`,
globally, with a per-folder override recorded in the manifest. No auto-detection by directory
presence." So target selection is the prerequisite for §6, and it is what this increment builds.

### §12's "verify before building" — both questions now have answers

Spec §12 asks two things to be checked rather than assumed. Both were researched against primary
vendor documentation.

**Q1: "What Antigravity and Grok actually read. Start with 'does it read `AGENTS.md`'."**

Both exist, both read file-based project config, and **both read `AGENTS.md` natively.** The
compile-into-the-folder premise holds for them.

- **Google Antigravity** (`antigravity.google/docs`) — an agentic IDE plus a CLI. CLI docs state
  "Create a GEMINI.md or AGENTS.md file at your workspace root… The agent automatically parses
  these rules on startup." Structured config lives under `.agents/`: `.agents/rules/*.md`,
  `.agents/skills/<name>/SKILL.md`, `.agents/agents/`, `.agents/mcp_config.json`,
  `.agents/hooks.json`. Caveat: the AGENTS.md confirmation is on **CLI** pages only; whether the
  IDE also reads a root `AGENTS.md` is unverified. Its global paths are inconsistent across doc
  pages (`~/.gemini/config/`, `~/.gemini/antigravity/`, `~/.gemini/antigravity-cli/`).
- **xAI Grok Build** (`docs.x.ai/build/*`, shipped 2026-05-14) — reads `AGENTS.md`, `Agents.md`,
  `AGENT.md`, `CLAUDE.md`, `Claude.md`, `CLAUDE.local.md`, plus `.grok/rules/*.md` and, for
  compatibility, `.claude/rules/` and `.cursor/rules/`. Skills at `.grok/skills/`, subagents at
  `.grok/agents/`. Note this is **not** the third-party `superagent-ai/grok-cli`, which has a
  different layout; search results conflate the two.

**Q2: "The hierarchy assumption" — do agents respect a hierarchical model?**

Mostly yes, but **the shapes differ enough that they cannot be relied on**, which vindicates
§6.1's decision to compile to a single flattened directory:

| agent    | hierarchy shape                                                                |
| -------- | ------------------------------------------------------------------------------ |
| Claude   | walks **up** to the filesystem root, concatenates all discovered files         |
| Codex    | walks **down** from the git root to cwd; explicitly does not go above the root |
| Cursor   | nested files merged with parents, more specific wins                           |
| Grok     | global → repo root **down** to cwd; deeper wins                                |
| Amp      | cwd + parents up to `$HOME`                                                    |
| Copilot  | **nearest file wins — precedence, not merge**                                  |
| OpenCode | **first match wins per category — not merged**                                 |

Up-walk vs. down-walk vs. nearest-wins vs. first-match-wins are four incompatible semantics. Any
layering scheme that encoded meaning in directory depth would mean something different in each.
§6's flat-directory compile is therefore the right call, and this note records why.

### The agent table: v1's is stale, so v2's is rebuilt from vendor docs

v1's `agentTable.ts` holds 13 rows, and spec §6.6 says the matrix is worth keeping. The **shape**
is worth keeping; a straight transcription of the **data** is not. Only two commits ever touched
that file, no row has been re-verified against a live tool since a July consolidation, and
comparing it against current vendor documentation turns up concrete errors:

- `cline` → `.cline/rules/AGENTS.md`. Cline's actual convention is `.clinerules/` at the project
  root. There is no `.cline/` directory.
- `opencode` → `.opencode/agents/` and `.opencode/commands/`. OpenCode uses those names but its
  global config is `~/.config/opencode/`, and v1 has no global override for it, so a global
  install writes to the wrong place.
- `gemini-cli` → `.gemini/commands/*.md`. Gemini CLI custom commands are **TOML**, and v1's
  slash-command loader copies only `.md`. Those files are inert.
- `codex` → project-level prompts. v1's own comment concedes Codex reads prompts from
  `~/.codex/prompts/` only and that "codex won't read them" for project installs — it writes them
  anyway, with no warning. That is precisely the silent degradation spec §6.6 forbids.
- **`skills/` is a Nori invention for 12 of the 13 rows.** `getSkillsDir` is hardcoded to
  `<agentDir>/skills` with no per-agent field. Only Claude Code had a native `.claude/skills/`
  convention at the time. Since then the ecosystem converged on `.agents/skills/`, which v1 does
  not write at all.
- Missing entirely: antigravity and grok, which spec §6.6 names as priority targets.

The 2026 reality the docs establish, and which v2's table encodes:

| agent    | instruction file | skills            | subagents                   | commands                  |
| -------- | ---------------- | ----------------- | --------------------------- | ------------------------- |
| `claude` | `CLAUDE.md`      | `.claude/skills/` | `.claude/agents/`           | `.claude/commands/`       |
| `codex`  | `AGENTS.md`      | `.agents/skills/` | `.codex/agents/` (**TOML**) | none — skills only        |
| `cursor` | `AGENTS.md`      | `.cursor/skills/` | `.cursor/agents/`           | none — migrated to skills |

And the three project-scoped capabilities beyond the instruction file and the three directories,
recorded here because these are the fields with the least prior art and the easiest to get wrong:

| agent    | mcp                  | hooks                   | statusline                              |
| -------- | -------------------- | ----------------------- | --------------------------------------- |
| `claude` | `.mcp.json`          | `.claude/settings.json` | `statusLine` in `.claude/settings.json` |
| `codex`  | `.codex/config.toml` | `.codex/hooks.json`     | not documented                          |
| `cursor` | `.cursor/mcp.json`   | `.cursor/hooks.json`    | not documented                          |

Two cautions attach to that second table. Claude's hooks and statusline are **two keys in one
file**, which is exactly the case spec §6.3 says needs key-level merging rather than whole-file
ownership — the table cannot express that and the compiler will have to. And Codex's
`config.toml` is primarily a _user-level_ file at `~/.codex/config.toml`; the project-scoped
`.codex/config.toml` is documented but is the weakest claim in either table, and is the same shape
of claim that produced v1's write-files-Codex-never-reads bug. Verify it against a live Codex
before the compiler starts emitting MCP configuration.

Three findings that change the design:

1. **Claude Code does not read `AGENTS.md`.** Its docs say so verbatim: "Claude Code reads
   `CLAUDE.md`, not `AGENTS.md`." It is the only agent in the survey that refuses it outright.
   So the instruction filename genuinely has to be per-agent; it is not a cosmetic difference.
2. **Codex subagents are TOML**, not markdown-with-frontmatter (`name`, `description`,
   `developer_instructions`). This is a real translation, not a directory rename — and it is a
   capability the compiler must either implement or report as dropped.
3. **Codex and Cursor have no project-level custom slash commands.** Codex's project scope is
   "not planned" upstream; Cursor migrated commands to skills. Writing command files for either is
   writing files nothing reads. v2 models this as `commandsDir: null` so §6.6's gap report can say
   so out loud, which is the entire point of having a matrix.

Also worth correcting: spec §13 lists as an open detail "whether `skill` and `subagent` warrant
separate trees… given Cursor has no subagent concept." **Cursor has subagents now**
(`cursor.com/docs/subagents`, `.cursor/agents/`), so that premise no longer holds.

### What to keep from v1's table, structurally

- **Derived capability flags, not hand-written ones.** v1 computes `mcp`/`hooks`/`statusline` from
  the row's own contents so the two cannot disagree. Keep that.
- **…but v1's flags are dead weight.** Nothing outside the description string reads
  `agent.capabilities.*`; the only real runtime branch tests a function's presence. v2's flags must
  drive the §6.6 gap report or they should not exist. This increment defines them so that they can.
- **v1 derives its capability names by string-matching loader names** (`extraNames.includes("hooks")`),
  which silently omits a fourth claude-only loader (`announcements`). Do not copy the stringly-typed
  derivation.
- **The golden-path test keyed as `Record<AgentName, ExpectedPaths>`** is the single best test in
  v1: because the key type is the agent-name union, adding an agent is a _compile error_ until its
  expected paths are written down. Exhaustiveness by type, not by loop. Copy this.
- **Copy the negative-space tests too** — v1 loops over all non-claude agents asserting the absence
  of claude-only features. That is what stops a capability quietly spreading.
- **Close one gap v1 left**: there is no invariant test that two agents cannot share a skills
  directory. Nothing structurally prevents two rows colliding and clobbering each other's output.
  A one-line distinctness assertion closes it.
- `agentNames.ts` exists as a zero-import leaf to break a genuine ESM cycle
  (`template → agentRegistry → agentTable → loaders → template`). v2 has no loaders and no
  template module yet, so **the split is not needed yet**; revisit when templating lands.

### `config`: v1 has no `get`/`set` to port

v1's `sks config` is a flag-driven interactive settings command with no key-addressed read path at
all. Its config lives at `~/.nori-config.json` (not under `~/.nori/`) and mixes credentials,
install directory, telemetry toggles, and `activeSkillset` in one file. So the CLI surface is new
work; only the file-handling discipline is worth porting.

**`activeSkillset` must not come across, and v1 shows exactly why.** Three separate mechanisms
exist in v1 purely to stop a directory-scoped operation from mutating global state: a
`resolved.source !== "cli"` gate repeated at eight write sites, a runtime-only
`persistActiveSkillset` flag threaded through `install → completeInstallation → configLoader`, and
`.nori-managed` marker files so `sks current -d <dir>` can answer without consulting config.
Transcript Q21 moved this into the folder-local compiled manifest. That deletes all three
mechanisms. (v1 also calls `canonicalSkillsetName()` _inside_ the config writer, so the config
layer does filesystem resolution as a side effect of writing. Do not carry that either.)

### Forward-compatibility: `looseObject`, not `object`, not `strictObject`

The sharpest finding of this increment, verified against the installed `zod@4.4.3`:

```
z.object({a}).parse({a:'x', fromNewerClient:1})       → {"a":"x"}                       // stripped
z.looseObject({a}).parse({a:'x', fromNewerClient:1})  → {"a":"x","fromNewerClient":1}   // preserved
```

`manifest.ts` uses `z.strictObject`, which is right for a **hand-authored** file — a typo'd key
should fail loudly. For a **machine-written** config file it is the opposite failure: an old client
would refuse to read a newer client's file outright. And plain `z.object` is worse than both,
because it strips silently: an old client doing read-modify-write would delete every key a newer
version wrote, with no error anywhere.

So: `z.looseObject` for config, and **write back the parsed object rather than reconstructing one
from typed fields.** This is the same lesson protobuf learned — proto3 3.0 dropped unknown fields
on deserialization and 3.5 reversed it — with the same caveat, that the preservation is lost the
moment you populate a fresh message from the old one's known fields.

The failure mode is not hypothetical. Claude Code has four public issues covering all three
variants: partial rewrite dropping unlisted fields (#62486, "the settings write path appears to
serialize only the schema fields relevant to the current operation"), stale-snapshot clobber where
the drift check logs telemetry without aborting the write (#27941, #49849), and non-atomic writes
producing truncated JSON (#29051, "227 corrupted backups in ~6 days"). v2's `writeJsonAtomic`
already handles the third. `looseObject` handles the first. Re-reading immediately before write,
inside the same call, handles the second.

### Corruption: fail hard, refuse to write, never auto-reset

Verified by corrupting each tool's config file and running both a read and a write:

| tool | read                                 | write   | exit |
| ---- | ------------------------------------ | ------- | ---- |
| git  | `fatal: bad config line 1 in file …` | refuses | 128  |
| gh   | `failed to read configuration: …`    | refuses | 1    |
| aws  | `Unable to parse config file: …`     | refuses | 255  |

Unanimous. The Node ecosystem converged the same way: `conf` v9.0.0 flipped `clearInvalidConfig`
from `true` to `false`, release note "A lot of people found the previous default surprising."
Auto-backup-and-reset is specifically what produced claude-code's 227 backup files in six days —
automatic recovery masked the bug instead of surfacing it.

v2's `readJsonFile` already returns `absent | unreadable | unparseable` as distinct outcomes, which
is the right shape. Map anything other than `absent` to a refusal that names the file and states
the two next actions.

### `config get` of an unset key

The interesting finding is that every surveyed tool **conflates "key not in the schema" with "key
in the schema but not set"**, and that conflation — not the exit code — is the actual defect. gh is
the clearest case: `gh config get editor` (known, unset) exits **0**, while `gh config get bogus`
exits **1**. So the exit code tracks schema membership, not set-ness, and an agent cannot use `$?`
to answer "is this configured?" `aws configure get bogus_key` and `aws configure get region`
(unset) both exit 1 with empty output — indistinguishable. And `gh config set bogus_key hello`
**succeeds at exit 0** with only a warning, so a typo persists to disk.

Measured surface of the prior art:

| tool                | `get` unset → stdout                            | exit                   |
| ------------------- | ----------------------------------------------- | ---------------------- |
| `git config --get`  | empty                                           | 1 (`--default` → 0)    |
| `gh config get`     | default if any; empty if none; error if unknown | 0 / 0 / 1              |
| `npm config get`    | literal `undefined` or `null` or the default    | **always 0**           |
| `aws configure get` | empty                                           | 1 (255 if profile bad) |

npm printing the six characters `undefined` at exit 0 is indistinguishable from a value of
`"undefined"`; that one is simply disqualifying.

Decision for v2 — three outcomes, and set-ness does not live in the exit code:

| situation             | exit | text stdout | `--json`                     |
| --------------------- | ---- | ----------- | ---------------------------- |
| key not in the schema | 2    | —           | error naming every valid key |
| key known, not set    | 0    | the default | `value`, `isSet:false`       |
| key known, set        | 0    | the value   | `value`, `isSet:true`        |

Exit 0 for known-but-unset, against git and aws precedent, for two reasons. First, git conceded the
point itself when it added `--default`: under git semantics the caller must write
`v=$(nori config get x) || v=<default>`, which forces the agent to already know the answer the
config system exists to provide. Second, a non-zero exit that means "normal, expected outcome"
teaches an agent to wrap the call in `|| true` — which then also swallows the typo case, the one
thing it actually needs to notice. The load-bearing part is **exit 2 for an unknown key**, and
validating on `set` as well as `get`, so a typo can never reach disk.

A `source` field (`"default"` vs `"file"`) was designed in on the strength of aws
(`NAME : VALUE : TYPE : LOCATION`, with `<not set>` as an explicit marker) and cargo
(`--show-origin`) having independently built provenance. **It was then dropped during test
review**, because with only one place a value can come from it was true exactly when `isSet` was
false — a second name for one bit. Provenance earns its place the moment there is a second source,
such as an environment override or the per-folder override spec §6.6 anticipates; adding it back is
one field.

### List-valued keys

`agents` is a list, so this needs a spelling. **Comma-separation is rejected** — npm actively
rejects it too (`omit=dev,optional` → "Must be one or more of: dev, optional, peer") — because
values containing commas need an escaping scheme, the caller must know per-key whether to split,
and empty-list is indistinguishable from one-element-empty-string. Repeated `--value` flags
instead, which also matches the skill's "every parameter is a flag" rule.

The design constraint worth stealing is git's, which is the best error message found in the whole
survey:

```
error: cannot overwrite multiple values with a single value
       Use a regexp, --add or --replace-all to change my.agents.   (exit 5)
```

That is a refusal to let a caller who meant _append_ silently truncate a list. v2 does the same
thing from the other direction: `set` on a list key replaces the whole list and says so, and
`add`/`remove` are the incremental verbs.

Two deliberate divergences from git: **`add` of an existing member is a no-op at exit 0**, and
**`remove` of a non-member is a no-op at exit 0**. git errors on both (exit 5), which forces a
caller to check-then-act — and check-then-act is a race. Agents converge declaratively and should
be able to re-run `add` without special-casing, the same reasoning as `mkdir -p` and `rm -f`.

A caution about growing exit codes organically: git's have collided. Verified on 2.43, unsetting a
nonexistent key and unsetting an ambiguous multi-valued key **both** return 5, and
`--get-all --default` returns 129. v2 keeps 0/1/2 and carries precision in the error `code` string
instead of minting new numbers.

### JSON shape for config reads

- `config get --json` → a single object with `key`, `value` and `isSet`. Not an array.
- `config list --json` → a **keyed object with nested metadata**,
  `{"agents":{"value":[…],"isSet":true}}`. Keyed because agents index by key; nested because a flat
  `{key: value}` map cannot gain per-entry metadata later without a breaking change — which is
  exactly the room a `source` field would need if it is ever added back.
- **Include defaults, marked**, and make text and JSON list the same entries. npm gets this wrong
  in a way worth avoiding: `npm config list` shows only what is set, `npm config list --json` shows
  the full merged set including defaults, so the two disagree about what they are listing.
- A list key is `[]` when empty — never `null`, never omitted.
- Errors stay on stderr so `config get --json | jq` cannot break on a diagnostic.

### Levenshtein for unknown keys and unknown agent names

Commander's built-in `suggestSimilar` covers unknown _commands_ and unknown _options_ only. Unknown
config **keys** and unknown agent **names** are values, so commander never sees them. `leven` would
be the dependency of choice, but installing needs asking first, so this is ~20 lines of
optimal-string-alignment distance in `src/core/suggest.ts`, matching commander's own thresholds
(`maxDistance = 3`, `minSimilarity = 0.4`) so suggestions read consistently wherever they come from.

### Decisions taken for increment 2

- **Three agent targets: `claude`, `codex`, `cursor`.** Spec §6.6's priority list, using its own
  short spellings (v1 said `claude-code` and `cursor-agent`; §6.6's example output says `cursor:`).
  antigravity and grok are §11-deferred and are **not** shipped as rows despite now being
  researched — three rows verified against vendor docs beat five with two unverified, and the
  research above is recorded so adding them later is transcription.
- **Unsupported capabilities are `null` in the table, not a guessed path.** Codex and Cursor get
  `commandsDir: null`. This is what lets §6.6's gap report be honest rather than writing files
  nothing reads, which is v1's `codex/prompts` bug.
- **`agents` is the only config key.** It is all §6.6 requires. The schema is a descriptor table so
  a second key is one entry, but inventing keys for verbs that do not exist yet is exactly the
  speculative generality this repo has been avoiding.
- **Default is `["claude"]`** when unset, matching v1's `DEFAULT_AGENT_NAME`. This is a default, not
  auto-detection: it does not read the project directory, so §6.6's ban is intact.
- **Config lives at `~/.nori/config.json`**, inside the existing `NORI_HOME` root. v1's
  `~/.nori-config.json` sat outside it, so `NORI_HOME` did not isolate it.
- **Key is a positional argument, values are repeated `--value` flags.** The positional matches the
  existing `new <name>` shape; repeated flags are what make list keys expressible without a
  comma-escaping scheme.
- **No `config edit`.** Spec §9 lists `edit` as a separate verb about editing _skillsets_, not
  config, and shelling out to `$EDITOR` is interactive — which the CLI contract forbids.
- **An exit-code rule, written down rather than left implicit.** 2 when the rejected input came
  from a set the CLI could have enumerated; 1 when a command ran and failed. Before this increment
  the only exit-2 cases came from commander, so the question never arose; adding enumerable-value
  failures forced it. A test now states the rule so the next verb does not have to guess.
- **`writeJsonAtomic` follows a symlinked destination.** Not a research finding — it came out of
  the test-quality review, which pointed out that `config.json` is the first file this tool
  rewrites repeatedly and invites hand-editing, so a dotfiles-repo symlink is realistic and an
  atomic rename would silently detach it. v1 handled this (and also preserved file mode, which
  matters there because its config held credentials and ours does not).

### What the code review caught

Two real bugs, found after the tests were green:

- **`remove` on an unset key materialised the default and marked the key chosen.** Both `add` and
  `remove` computed their new value from the value _in force_ (the default, when nothing is stored)
  but compared it against what was _stored_, so `config remove agents --value codex` on a fresh
  machine wrote `{"agents":["claude"]}` and flipped `isSet` to true. Since `isSet` is how the tool
  records that a user chose a target, that silently pinned `claude` for someone who never picked it.
  The fix names the comparison basis explicitly: `set`/`unset` are about whether a choice exists and
  compare against the stored value, `add`/`remove` are about content and compare against the value
  in force. Every idempotence test had done an explicit `set` first, which is why none of them
  caught it.
- **`help <command>` printed the right help and then contradicted it**, exiting 2 with "no command
  given", and under `--json` emitted prose _and_ an error document on the same stream. Same root
  cause for `--json --version`. The detection scanned argv for `--help`/`-h` and checked
  `argv[0]` for `--version`, neither of which recognises commander's `help` subcommand form. This
  predates the increment, but `config`'s nested help is what started advertising `help [command]`
  to readers. Commander already distinguishes the two cases by `err.exitCode` (0 when help was
  asked for, 1 when it fell back), so the argv sniffing was replaced with that.

And three defects in code this increment introduced:

- **The symlink follow resolved one hop and caught every error.** With `a → b → c`, `realpath`
  fails when `c` does not exist, the `readlink` fallback returned `b`, and the write then renamed
  over `b` — destroying an intermediate symlink, which is the exact failure the feature exists to
  prevent. The fallback also swallowed `ELOOP`, so a circular pair got clobbered instead of
  refused. Replaced with an explicit hop-by-hop walk with a cap, which needs no `realpath` at all
  and handles dangling links, relative targets, chains and cycles uniformly.
- **A failed write named the temp file, not the destination.** `ENOENT ... open
'/…/.config.json.4025269.0a41d85.tmp'` is unactionable for a CLI whose stated contract is errors
  that state the next action. Failures are now reported against the path the caller asked for, with
  the original error kept as `cause`. The test that was supposed to guard this passed vacuously,
  because the temp filename contains the parent directory name it was asserting on.
- **`namedCommand` stopped at the first flag**, so a global option written before the command name
  would send a nested error back to listing root commands. Unreachable today — `--json` is the only
  global flag and the JSON branch does not use the command list — so there is no test that can fail
  for it; it steps over flags now on the grounds that the second global flag should not reintroduce
  a fixed bug.

### What the test-quality review changed

Worth recording because the review's most useful findings were about tests that _passed_:

- The agent-table golden fixture originally covered four of the row's nine fields. Since the point
  of typing it as `Record<AgentName, …>` is exhaustiveness-by-compiler, a partial fixture meant a
  wrong statusline path would ship green. It now pins the whole row.
- Four of the seven suggester tests could not fail: an empty input is far from every candidate on
  length alone, so it passed with no empty-input handling at all, and `toContain` meant a
  suggester returning _everything_ satisfied every typo case. Rewritten with `toEqual` and with
  competitors deliberately inside the threshold.
- The first version of "usage errors name config's own subcommands" passed against the broken
  implementation, because commander's own buffered help happens to list them. Only the guidance
  line distinguishes the two, so the assertion had to be narrowed to that line.
- Mutation testing was run over ten behaviours; two survived on the first pass. One was benign (the
  skip-the-write-when-unchanged branch is an optimisation, not observable behaviour), the other was
  the subcommand-enumeration test above.

### Deliberately not adopted

- **A `config schema --json` verb.** Recommended by the research as strictly better than parsing
  `--help` for an agent, and it is a fair point. Declined for now because `config list` already
  emits every key with its default and set-ness, which answers the same question with one fewer
  verb. Reconsider when there are enough keys that types and allowed values stop being obvious.
- **A distinct exit code for an unparseable config file** (the research argued 3, so an agent
  branches to repair rather than retry). Declined: the CLI already documents 0/1/2, the error
  `code` string carries the distinction with more precision than a number can, and minting a code
  per failure class means every future failure needs that argument had again.
- **File locking around read-modify-write.** `writeJsonAtomic` prevents torn files but not lost
  updates, and `proper-lockfile` would close it. Not adopted: it needs a new dependency, and the
  only writer is an explicit `config set`/`add`/`remove` — a user or agent racing two of those
  against each other is not a workload worth a dependency yet. Revisit if compile ever writes config.
- **Honoring `XDG_CACHE_HOME` for the skillset cache** while config stays in `~/.nori`. The
  argument is real — `rm -rf ~/.nori` currently takes both, and cache-excluding backup tools will
  not skip `~/.nori/skillsets`. Declined because increment 1 established that the cache holds
  user-authored skillsets and is _not_ safely regenerable, which is the whole reason it was kept
  out of a cache directory in the first place.
