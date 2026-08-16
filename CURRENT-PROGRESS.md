# Current Progress

Where the `nori-skillsets` v2 client stands against `~/code/nori/nori-skillsets-v2/spec.md`.
Newest increment last. Rationale for decisions lives in [RESEARCH-NOTES.md](RESEARCH-NOTES.md);
architecture lives in the `docs.md` noridocs.

---

## Verb surface (spec §9)

| verb                                                        | status                        |
| ----------------------------------------------------------- | ----------------------------- |
| `new`                                                       | done                          |
| `list`                                                      | done                          |
| `dir`                                                       | done                          |
| `config`                                                    | done (one key: `agents`)      |
| `init`, `fork`                                              | not started                   |
| `status`, `explain <path>`                                  | not started                   |
| `switch`, `layer`, `unlayer`, `clear`                       | not started                   |
| `edit`                                                      | not started                   |
| `login`, `logout`, `search`                                 | not started (needs registrar) |
| `download`, `clone`, `submit`, `publish`, `promote`, `sync` | not started (needs registrar) |
| `completion`                                                | not started                   |

---

## Increment 1 — 2026-08-16 — scaffold, manifest model, cache paths, `new`/`list`/`dir`

The repo was empty before this (one `README.md` at `Initial commit`). Spec §14 sets the build
order — "the client's local half first" — so this increment is the foundation plus the three
verbs that depend on neither the registrar nor the compiler.

### Delivered

- **Package scaffold.** TypeScript 5.9 (`module: nodenext`, no path aliases), commander 14,
  zod 4, semver 7, vitest 4, eslint 9 flat config, prettier. Published identity preserved per
  spec §14: npm name `nori-skillsets` with `nori-skillset` and `sks` bin aliases. `engines`
  is `node >=20.10.0` (the floor at which `fs.writeFile`'s `flush` option stops being silently
  ignored, which the atomic write depends on). Build is `tsc` via a build-only tsconfig that
  keeps tests and test helpers out of the published tarball.
- **`src/core/`** — `paths.ts` (`NORI_HOME` override, cache resolution, path-containment guard),
  `manifest.ts` (zod schema for `nori.json` per spec §3.1), `names.ts` (filesystem-safe unit-name
  validation), `fsutil.ts` (atomic JSON write; a read that separates absent from unreadable from
  unparseable, which is what lets `list` skip a broken entry instead of aborting).
- **`src/commands/`** — `new`, `list`, `dir` as plain async functions returning result objects.
- **`src/cli/`** — commander wiring built to the building-agentic-cli-tools rules: no colors,
  no spinners, no prompts, every parameter a flag, `--json` on every verb, help on bare
  invocation exiting 0, per-subcommand help naming its own source file, and unknown-input errors
  that suggest the nearest match, enumerate the valid set, and point at the source.
- **183 tests**, all in-process, no build step required. Lint (types + eslint + prettier) clean.
  Key tests were mutation-checked: deleting the sort, the dot-directory filter, the atomic
  rename, or the subcommand-help branch each makes the test named for it fail.
- Noridocs for the root and every `src/` folder; README covering the agent-facing contract and
  the v1 upgrade story.
- **CI**, which the repo had none of. Two jobs, because the two Node claims differ: lint/test/build
  run on 20.19 and 22 (vite requires `^20.19.0 || >=22.12.0`), while a separate job builds on 22
  and then runs the _built CLI_ on 20.10 — the only thing `engines` actually constrains. It also
  asserts the pinned floor matches `package.json`, and that the tarball carries no test files.

### Decisions taken (and what they cost)

- **zod replaces v1's ajv.** ajv never names the allowed values on an enum failure nor the
  offending key on an unknown-property failure, which is useless to an agent that must be told
  the next action. zod also gives free type inference and can still emit JSON Schema via
  `z.toJSONSchema` if editor autocomplete is wanted later.
- **Cache is flat at `~/.nori/skillsets/<name>/`; v1's `personal`/`public`/`<org>` buckets are
  dropped**, following spec §2.1's removal of cross-org namespacing. Cost: a public and an org
  unit of the same name cannot coexist locally. Flagged as an open question below.
- **`NORI_HOME` replaces v1's `NORI_GLOBAL_CONFIG`** and names the `.nori` root directly, like
  `CARGO_HOME`. v2 ignores the v1 variable, so a stale v1 test env cannot redirect v2 writes.
- **No client-side migration.** Spec §15 says caches are left alone; v2 starts empty and never
  reads, moves, or deletes `~/.nori/profiles/`.
- **`list` exits 0 on an empty cache**, where v1 exited 1. "No results" is not an error. This
  breaks v1's completion script contract, which treats nonzero as "no completions".
- **`new` scaffolds `nori.json` + an empty `AGENTS.md`**, matching spec §2.1's unit tree. v1 wrote
  only `nori.json`.
- **`--json` is adopted** as the machine-readable spelling, and the **"learn more" pointer goes to
  stderr** so `list`'s one-line-per-unit stdout stays parseable.

### Notable implementation traps, already handled

- `semver.valid()` normalizes rather than rejects — it returns truthy for `v1.2.0`, `" 1.2.0 "`,
  and `1.2.3+build`. The exact-version gate is `semver.valid(s) === s`.
- commander's `configureHelp` leaks into subcommands via `copyInheritedSettings`, so `formatHelp`
  branches on `cmd.parent === null` or `list --help` prints root help.
- `enablePositionalOptions()` is **required**, or `new --version 1.2.0` triggers the root's
  version flag instead of setting a manifest version. Consequence: every subcommand declares its
  own `--json`, and both orderings resolve to the same decision.
- `--help`/`--version` write output _before_ throwing `CommanderError`; handling the throw
  naively double-prints. Commander also raises a help code when it _falls back_ to help because
  no command was named, which must not be treated as success — `nori --json` alone is a usage
  error, not an exit-0 with empty stdout.
- `--json` cannot be decided from raw argv alone on the success path: in
  `new x --description --json`, commander consumes `--json` as the description's value. The
  decision is taken from the options commander resolved, with the argv scan kept only for
  usage errors raised before parsing completes.
- `mkdir(dir, { recursive: true })` suppresses `EEXIST`, which is the one atomic no-clobber
  guard the OS offers. `new` creates non-recursively so a concurrent creator cannot win the race.

---

## Increment 2 — 2026-08-16 — agent capability table and the `config` verb

Spec §6.6 gates all of §6 on this: "Agents are chosen explicitly via `nori config`, globally, with
a per-folder override recorded in the manifest. No auto-detection by directory presence." Nothing
in the compile pipeline can be written until there is an answer to "which agents am I compiling
for, and what can each one hold." This increment builds that and stops there.

### Delivered

- **`src/core/agents.ts`** — one row per target for `claude`, `codex` and `cursor`, spec §6.6's
  priority list, using §6.6's own short spellings rather than v1's `claude-code`/`cursor-agent`.
  Each row carries project-relative locations for the instruction file, skills, subagents (plus
  their on-disk format), commands, MCP, hooks and statusline. The capability-gap list is
  **derived** from whether a row has a location, so a flag can never claim support the table does
  not provide a home for.
- **`src/core/config.ts`** — `~/.nori/config.json`, a zod `looseObject` over it, a descriptor
  table (`CONFIG_KEYS` / `CONFIG_KEY_INFO`) carrying each key's description, default and accepted
  values, and a load/save pair that refuses to write a file it could not fully read.
- **`src/core/suggest.ts`** — optimal string alignment distance at commander's own thresholds, for
  unknown config keys and unknown setting _values_, which commander never sees.
- **`src/commands/config.ts`** — `get`, `list`, `set`, `add`, `remove`, `unset` as plain async
  functions returning result objects, wired into commander as the CLI's first nested subcommands.
- **`writeJsonAtomic` now follows a symlinked destination.** `config.json` is the first file this
  tool rewrites repeatedly and invites users to hand-edit, so a dotfiles-repo symlink is realistic
  — and an atomic rename over the link would silently detach it.
- **305 tests total**, lint and build clean, and the built artifact smoke-tested end to end. Ten
  behaviours were mutation-checked: removing the unknown-key passthrough, the pre-write guard, the
  deduplication, the symlink walk, the destination-naming error, the comparison basis, the
  exit-code-based help detection, the derived capability gaps, the transposition scoring, or the
  argv walk each makes the test named for it fail.

### Decisions taken (and what they cost)

- **Unsupported means `null`, never a plausible path.** Codex and Cursor get `commandsDir: null`.
  v1 wrote Codex prompt files into a directory its own source comment admits "codex won't read",
  with no warning — the exact silent degradation §6.6 forbids. Cost: the table is smaller and
  less impressive-looking than v1's thirteen rows.
- **v1's table was not transcribed.** Its data is stale — `cline` points at a `.cline/` directory
  that does not exist, Gemini commands are written as `.md` when Gemini reads TOML, and `skills/`
  is a Nori invention for twelve of its thirteen rows. Only the _shape_ was worth keeping.
- **Three rows, not five.** antigravity and grok are now researched (see RESEARCH-NOTES) but are
  §11-deferred; a row nobody can test against is a promise that cannot be kept.
- **`z.looseObject` for config, against `z.strictObject` for the manifest.** A hand-authored file
  should reject a typo'd key; a machine-written one must survive being read by an older client.
  `z.object` is worse than either, because it strips silently. Cost: callers must write back the
  object they were handed rather than rebuild one, which is an invariant a future contributor can
  break without any test but the one that names it failing.
- **Value validation is not in the schema.** Shape is checked on read; membership is checked at
  the `set`/`add` boundary. A config naming an unknown agent stays readable and is reported as a
  problem, per Principle 7.
- **Exit codes now have a stated rule**: 2 when the rejected input came from a set the CLI could
  have enumerated, 1 when a command ran and failed. This was previously implicit and inconsistent
  once `config` added enumerable-value failures; there is now a test that states it.
- **`get` of a known-but-unset key exits 0** with the default, carrying set-ness in `isSet`. A
  non-zero exit for an expected outcome teaches a caller to `|| true`, which then also swallows
  the typo case.
- **`add`/`remove` are idempotent**, diverging from git, which errors on both. Check-then-act is a
  race, and agents converge declaratively.
- **`agents: []` is a real state**, distinct from unset. Removing the last agent means "compile
  for nothing" and must not silently restore the default.
- **`activeSkillset` is deliberately absent.** v1 stored it globally and needed three separate
  mechanisms to stop directory-scoped operations mutating it. `switch` must not add it back.
- **`source` was designed in and then dropped.** It would have carried `default` vs `file`, but it
  was true exactly when `isSet` was false, so it was a second name for one bit.

### Notable implementation traps, already handled

- `resolveWantsJson` had to start recursing: with nested subcommands, `--json` can be carried at
  any depth, and the one-level scan silently produced prose for `config get agents --json`.
- Usage errors enumerated the **root's** commands, so a mistake inside `config` pointed the reader
  at the wrong interface. Fixed by walking argv to the deepest command actually named. The first
  test written for this passed against the broken code — commander's own buffered help happens to
  list the right subcommands — so the test had to be narrowed to the guidance line itself.
- The `Record<AgentName, AgentTarget>` test fixture is typed as the whole row, not a subset: a new
  _field_ is then as much a compile error as a new agent. An earlier version covered four of the
  row's nine fields, which would have let a wrong statusline path ship green.
- `configAdd`/`configRemove` originally read the config, computed a new value, then called a
  helper that read it again. Now the new value is a function of the loaded config, so an
  incremental edit reads once, immediately before writing.

### Caught in review, after the tests were green

Recorded because in each case the tests passed and the bug was real.

- **`remove` on an unset key wrote the default out and marked the key chosen.** `add`/`remove`
  computed from the value _in force_ but compared against what was _stored_, so a no-op remove on a
  fresh machine produced `{"agents":["claude"]}` with `isSet: true` — silently pinning a target
  nobody picked, which is the one thing §6.6's explicit-choice requirement exists to prevent. The
  comparison basis is now named per verb. Every idempotence test had done an explicit `set` first,
  which is exactly why none of them caught it.
- **`help <command>` printed the right help and then contradicted it** with "no command given" and
  exit 2, and under `--json` put prose and an error document on the same stream. `--json --version`
  did the same. Pre-existing since increment 1, but `config`'s nested help is what began advertising
  `help [command]` to readers. Commander distinguishes "help was asked for" from "help was fallen
  back to" by `err.exitCode`, which replaces the argv sniffing that could not see the `help` form.
- **The symlink follow resolved one hop** and so destroyed an intermediate link in a two-link
  chain — the precise failure it was added to prevent — and swallowed `ELOOP`, clobbering a
  circular pair instead of refusing. Replaced by an explicit hop-by-hop walk with a cap.
- **A failed write named the temp file rather than the destination**, which is unactionable. The
  test guarding this passed vacuously, because the temp filename embeds the directory name it
  asserted on.

---

## Open questions carried forward

These were flagged in the increment-1 plan and are unresolved. The first three get expensive to
reverse once more verbs exist.

1. **Is `--json` the wanted spelling?** The spec demands "machine-readable output" but never names
   a flag; the transcript mentions `--json` once, as an example inside a question, never adopting
   it. Adopted here on the strength of ecosystem convention.
2. **What should the "learn more" pointer say, and should it be suppressible?** Spec §9 hardens
   "every non-interactive invocation prints" it, but the transcript's only statement is the softer
   "we _could_ make it so", and text/destination/stream are unspecified. An agent that already
   knows the interface pays for that line on every invocation.
3. **Are the buckets really gone?** §2.1's no-cross-org-namespacing is about the _org repo_, not
   the local cache — and the cache is the one place a user legitimately holds units from several
   origins at once. Confirm before `download` makes it costly to reverse.
4. **Starting version for a new unit** is `1.0.0`, matching v1. Nothing in the spec says.
5. **Should `list` show only skillsets or all three unit types?** Currently all three, so the
   answer is visible rather than assumed — but §5.3 materializes deps inline, which suggests
   skills may never be top-level cache entries at all.

Also unresolved by spec or transcript, and deferred until a verb needs them: the exact
`~/.nori/skillsets/<name>/` tree (v1 used flat `skills/`/`subagents/`, the repo layout uses
`inlined-skills/`/`inlined-subagents/` — that difference _is_ the "IR → repo layout" transform of
§5.1 and is described nowhere), and client behavior when a directly-addressed unit has a
malformed manifest (no verb addresses a single unit by name yet).

Added by increment 2:

6. **Should `config` grow a `schema` subcommand?** For an agent it strictly dominates parsing
   `--help` — one call enumerating keys, types, defaults and allowed values. Declined for now
   because `config list` already reports every key with its default and set-ness. Revisit when
   there are enough keys that types stop being obvious.
7. **Should the skillset cache honour `XDG_CACHE_HOME` while config stays in `~/.nori`?**
   `rm -rf ~/.nori` currently takes both, and cache-excluding backup tools will not skip
   `~/.nori/skillsets`. Declined because increment 1 established the cache is not safely
   regenerable, which is why it was kept out of a cache directory to begin with.
8. **Is `agents` really the only setting worth having?** It is all §6.6 requires, and every other
   candidate belongs to a verb that does not exist yet. But every key is list-valued today, so a
   future scalar key will need a kind discriminant added to the descriptor table.

---

## Spec §12 — "verify before building" is now answered

Both questions the spec asked to be checked rather than assumed have been researched against
primary vendor documentation. Details in RESEARCH-NOTES.md; the outcome:

- **Antigravity and Grok both exist, both read file-based project config, and both read
  `AGENTS.md` natively.** The compile-into-the-folder premise holds for them, so §6 is not built
  on a false assumption. Their paths are recorded and are transcription work whenever §11's
  deferral is lifted.
- **The hierarchy assumption does not hold uniformly, and that vindicates §6.1.** Claude walks
  _up_ the tree, Codex walks _down_ from the git root, Copilot takes nearest-wins rather than
  merging, and OpenCode takes first-match-wins. Four incompatible semantics, so any scheme that
  encoded meaning in directory depth would mean something different per agent. Compiling to a
  single flat directory is the right call.

One spec correction falls out of the same research: §13 lists as an open detail whether skills and
subagents warrant separate trees "given Cursor has no subagent concept." **Cursor has subagents
now**, so that premise no longer holds.

---

## Suggested next increment

The rest of the compile pipeline (spec §6), now unblocked. Natural order: the compiled manifest of
§3.4 with hash-on-write (§6.4), then the managed-block engine for shared instruction files (§6.2,
§6.3), then `switch`, then `layer`/`unlayer`/`clear`.

Two things to settle first, both of which this increment deliberately left alone:

- **The `~/.nori/skillsets/<name>/` tree** is still undescribed anywhere, and the compiler is the
  first thing that has to read it. That is open question 3 in the list above, and it stops being
  deferrable now.
- **Version selection from a floor** (RESEARCH-NOTES, increment 1) — floor resolution is
  Go-MVS-shaped max-of-minimums, but what to install from that floor is a separate decision with
  three candidate forms and no spec guidance.

`unsupportedCapabilities` exists but has no consumer yet. §6.6's per-target gap report is its
first, and until then nothing exercises it beyond its own tests — v1's equivalent flags were dead
weight for the same reason, so this should not be left unwired for long.
