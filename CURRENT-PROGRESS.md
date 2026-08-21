# Current Progress

Where the `nori-skillsets` v2 client stands against `~/code/nori/nori-skillsets-v2/spec.md`.
Newest increment last. Rationale for decisions lives in [RESEARCH-NOTES.md](RESEARCH-NOTES.md);
architecture lives in the `docs.md` noridocs.

---

## Verb surface (spec §9)

| verb                                  | status                          |
| ------------------------------------- | ------------------------------- |
| `new`                                 | done                            |
| `list`                                | done                            |
| `dir`                                 | done                            |
| `config`                              | done (one key: `agents`)        |
| `init`                                | done (with `--assist`)          |
| `fork`                                | done                            |
| `status`, `explain <path>`            | done                            |
| `switch`, `layer`, `unlayer`, `clear` | done                            |
| `edit`                                | done (prints a path, no editor) |
| `login`, `logout`                     | done                            |
| `search`                              | done                            |
| `download`                            | done                            |
| `clone`                               | done                            |
| `submit`                              | done                            |
| `promote`                             | done                            |
| `sync`                                | done                            |
| `publish`                             | done                            |
| `completion`                          | done (bash and zsh)             |
| `export`                              | done (§6.8, Claude plugin)      |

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
- **`list` exits 0 on an empty cache**, where v1 exited 1. "No results" is not an error. The exit
  code was never the thing that mattered — v1's completion script does not inspect it at all. What
  v1 got wrong was the stream: its empty-cache message went to **stdout** (`@clack/prompts`'
  `log.error` writes there by default), so the `2>/dev/null` in its completion script could not
  suppress it and five words of prose were offered as skillset candidates.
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

## Increment 3 — 2026-08-16 — managed blocks, the compiled manifest, and the hash-tracked writer

Spec §6.4 calls edit detection "not optional" — agents edit `.claude/skills/**` constantly, so not
trying means silent data loss on every `switch`. This is the write half of the compile pipeline: the
§3.4 manifest that holds the hashes, the §6.2/§6.3 block engine that gives per-layer hashing its
boundaries, and the writer that applies both. `switch` is the increment after; it computes the
desired output and hands it here. Nothing is wired into the CLI yet.

### Delivered

- **`src/core/blocks.ts`** — pure text, no filesystem. `parseBlocks` and `spliceBlocks` over
  `<!-- BEGIN NORI MANAGED BLOCK: <layer> -->` regions, with a `hash` variant for `.gitignore`. The
  layer name is in **both** sentinels; nori's blocks in one file form a single contiguous region
  rewritten as a unit, which is what makes §6.2's ordering hold under insertion, removal and
  reordering rather than only on first write. Line endings are detected and matched, all marker work
  happens on a line array carrying each line's own ending, and a CommonMark six-condition fence
  scanner keeps a sentinel quoted inside a ``` or `~~~` example from being read as real.
- **`src/core/compiled.ts`** — `<project>/.nori/manifest.json` plus a self-written `.nori/.gitignore`
  containing `*`. `manifestVersion: 1`, refuse anything higher, and the version is checked _before_
  the schema so a newer manifest reports "upgrade" rather than "delete this". Load never writes.
- **`src/core/output.ts`** — `applyOutputs`, the only module in the repo that writes into a user's
  project. Five outcomes per path (`written`, `unchanged`, `removed`, `kept`, `refusals`), refusals
  per-path that never abort the run, directory pruning driven by what was actually deleted, and the
  manifest saved last. Called with nothing wanted it **is** `clear`.
- **`paths.ts`** gained `compiledStateDir`, `compiledManifestPath` and `isInsideProject`; **`fsutil.ts`**
  gained `writeTextAtomic`, with `writeJsonAtomic` now a wrapper over it.
- **409 tests**, lint and build clean. Sixteen behaviours were mutation-checked: removing the fence
  scan, the duplicate-layer check, the line-ending detection, the per-line body endings, the
  interleave check, the body-sentinel guard, the blank-line drop on removal, the hash normalisation,
  the exclusive create of `.nori/.gitignore`, the version-before-schema order, the block style in the
  manifest, the drift check over layers no longer wanted, the claim retention on refusal, the
  hand-back, `rmdir` in place of a recursive delete, or `unlink` in place of one each makes the test
  named for it fail.

### Decisions taken (and what they cost)

- **The layer name goes in both sentinels.** Every surveyed tool that names only the opening marker
  has the same latent bug — with a shared closing marker, rewriting block A spans to B's close and
  deletes it (ansible/ansible#47192). Cost: v1's markers are unreadable to v2, so a folder compiled
  by v1 gets a second region below v1's rather than an upgrade in place.
- **HTML comments for markdown**, because Claude Code strips block-level HTML comments before
  injecting an instruction file, so the sentinels cost no context. v1's `#` form renders as an H1.
- **Malformed sentinels are refused, never repaired**, including when the caller is trying to
  _remove_ every block. Cost: a user who breaks the sentinels cannot `clear` until they fix them —
  chosen over v1's behaviour, whose `\n?`-on-both-ends pattern glued the surrounding user lines
  together.
- **Fence scanning is gated on the comment style, not the filename**, and does not model fences
  inside list items or blockquotes, or indented code blocks. That is sound only because the sentinel
  is matched at column zero across the whole line; loosening the anchoring reintroduces all of them.
- **Refusal granularity is per file, diagnosis is per layer.** Spec §6.4's "hash each managed block
  independently" is about hashing, and that is what buys the precise message ("the block for _beta_
  was edited"). Refusing the whole file is what keeps the region-as-a-unit model coherent — the
  alternative is preserving one block's text while moving it, which is a change the user did not ask
  for.
- **A file can be handed back; a block cannot.** A refusal while the path is still wanted keeps the
  claim, so the next run still says "you edited this" rather than "something is here". A claim
  released while the path is no longer wanted becomes a `kept` hand-back. Blocks have no hand-back
  arm, because unclaimed sentinels would make nori refuse that file for ever.
- **A shared file is deleted when removing nori's blocks leaves it empty**, decided from the
  resulting text rather than a "nori created this" flag that could disagree with the disk. Cost: a
  file that was empty _before_ nori first wrote to it is deleted rather than restored to empty.
- **Directories are not recorded**, following pip's `RECORD`. Cost, stated rather than hidden: a
  directory the _user_ created that nori happens to empty is pruned. The alternative is a second
  ownership ledger with its own drift problem.
- **Hashing is sha256 over bytes with CRLF collapsed to LF.** Normalising means `core.autocrlf` is
  not mistaken for an edit; hashing bytes rather than decoded text means invalid UTF-8 in a damaged
  file is not laundered through U+FFFD into something that re-encodes as unmodified. This is a
  text-only rule and will be wrong for binary assets, which the writer cannot yet carry.
- **The manifest is written last.** Manifest-first would claim digests for content never written, and
  false drift is the worse failure — spurious prompts are what teach people to reach for a force
  flag. The orphan that manifest-last leaves folds into the "something that is not mine is here"
  refusal §6.3 requires anyway.
- **`style` is recorded per block record.** Removing a block from a file no layer wants any more has
  to find its sentinels, and by then nothing in the request says which comment syntax that file used.

### Notable implementation traps, already handled

- `path.relative(root, target).startsWith("..")` rejects a legitimate file named `..foo`. The
  predicate needs the separator, and `isAbsolute` besides — a Windows drive change is reported by
  `path.relative` returning the target unchanged, and nothing else catches it.
- `fs.rm({ recursive: true, force: true })` silently deletes the whole tree when a recorded path has
  become a directory. `unlink` reports `EISDIR` and refuses. `force` suppresses only `ENOENT`, and
  `fs.rm` reports a directory as `ERR_FS_EISDIR`, not `EISDIR`, so a check on the documented code
  never matches.
- `rmdir` reports a non-empty directory as `ENOTEMPTY` _or_ `EEXIST` — POSIX requires both to exist
  with distinct values — and `EACCES`/`EPERM`/`EROFS`/`EBUSY` mean "may be non-empty", never "empty".
  Node's own rimraf treats `EPERM` as `ENOTEMPTY` on every platform at this package's Node floor.
- A `readdir` emptiness pre-check is not a correctness mechanism: npm's `fs-vacuum` pre-checks and
  still has to handle the race afterwards, so it only adds a window.
- The sync `fs.writeFileSync` silently drops `flush` when handed a string, on every Node since 20.11.
  `writeTextAtomic` uses the async API, which is unaffected.
- eslint's `no-irregular-whitespace` rejects a literal `U+2028` in a test fixture; it has to be
  written as an escape.

### Caught in review, after the tests were green

- **A refusal on a path that had become a directory wrote `layer: ""` into the manifest**, which then
  failed the manifest's own schema on the next read — so a working-as-intended refusal permanently
  wedged every later compile in that folder. Root cause: the claim map held a digest instead of the
  record, so keeping a claim meant rebuilding one and losing a field. Claims are now kept whole.
- **Three tests could not fail.** A prune test asserted the project root still existed, which
  `.nori/` guarantees regardless; a version-mismatch message asserted `toContain("1")` against a
  message that already contained a random temp path, which passes ~8% of the time by accident; and a
  path-escape test asserted only the result object, so an implementation that wrote the escaping file
  _and_ reported a refusal passed. All three were rewritten to discriminate.
- **A `cp -r` test passed against an implementation that walked _up_ to find `.nori`**, because the
  original was left in place. It now deletes the original first.
- **`writeJsonAtomic`'s error message named the temp file rather than the destination** was fixed in
  increment 2; the same reasoning now applies to `writeTextAtomic`, which inherited it.
- Thirteen tests were removed as verified-redundant or vacuous, and one gap they hid was closed: a
  multi-line block body in a CRLF file was getting LF endings, and nothing caught it because every
  CRLF test used a single-line body.

### Caught in the pre-PR review, all reproduced before being fixed

The self-review found six real defects that the whole green suite had missed. Each was reproduced
against the built module before anything was changed, and each now has a test that fails when the fix
is reverted.

- **A block body ending in a newline refused itself for ever.** The writer hashed the raw body; the
  reader gets it back with the trailing newline gone, because the closing sentinel is on its own
  line. So the recorded digest was one the reader could never reproduce, and run 2 reported
  `BLOCK_MODIFIED` — after which the block could be neither updated nor cleared. Compiled
  instruction text always ends with a newline, so this was the _ordinary_ input, not an edge case;
  the module's own test file says as much two lines above where it was missed. Both sides now go
  through one `canonicalBody`.
- **A managed block nori had no claim for was silently deleted.** The unmanaged-block check iterated
  the _desired_ layers and asked whether each was on disk, never the reverse — so a block whose layer
  nobody asked about was invisible to it, and the wholesale region rewrite dropped it with no
  refusal. The compiled manifest is gitignored and the instruction file is not, so a colleague
  cloning the repo and running `switch` is precisely the case: every block present, no claim for any
  of them. This is the data loss §6.3 exists to prevent. The check now iterates what is on disk.
- **A claim naming a path outside the project was deleted without a word.** Desired paths were
  containment-checked; claims were not — and a claim comes from a file a user can hand-edit, while
  being the input that drives deletion. Both are checked now, and nori's own `.nori/` is excluded
  alongside, so a layer shipping `.nori/manifest.json` can no longer be written and then immediately
  overwritten by the manifest save.
- **An unclosed code fence produced a duplicate block on every single run.** A fence nobody closes
  hides every sentinel below it, so an existing region reads as _no_ region and the append branch
  fires — for ever. RESEARCH-NOTES had recorded this risk as "accepted, because the duplicate-name
  check refuses it on the following run". That reasoning was wrong: the duplicate check runs inside
  the same scan the fence mask blinds, so it never fires. Both a user file and a block body in that
  state are now refused, which is markdown-toc's posture — fail diagnosably rather than corrupt.
- **The same path from two layers** produced a bogus `PATH_UNMANAGED` on a file nori had written
  milliseconds earlier, then on the next run put the path in two outcome buckets with two manifest
  records. §6.2's collision resolution belongs to whoever computes the desired set, so this is now an
  explicit `PATH_DUPLICATED` refusal rather than an undocumented precondition.
- **Removal deleted a symlink the writer had deliberately followed.** `writeTextAtomic` resolves a
  link to what it names, which is what makes a dotfiles-repo `CLAUDE.md` work — but removal unlinked
  the path, taking the user's link and orphaning nori's content in the target. A claimed path that is
  now a link is refused.

Two smaller things from the same review: `PATH_UNWRITABLE` passed a bare errno through where every
other refusal names a next action, and the `removed` bucket's documentation described only the
deleted-file case when it also covers "the last of nori's blocks came out of a file that stays".

---

## Increment 4 — 2026-08-16 — the cache IR, templating, the layer compiler, and `switch`/`layer`/`unlayer`/`clear`

The read half of the compile pipeline, and the four verbs that drive it. Increment 3 left
`applyOutputs` with no caller; this is the caller. Spec §5.5 and all of §6 are now implemented, and
the client's local half — the part §14 says to build first — does something end to end for the first
time.

### Delivered

- **`src/core/skillset.ts`** — reads `~/.nori/skillsets/<name>/` into an in-memory IR. The tree was
  undescribed anywhere and is settled here as the §2.1 repo layout (`nori.json`, `AGENTS.md`,
  `inlined-skills/`, `inlined-subagents/`, `commands/`) plus top-level `skills/` and `subagents/`
  for §5.3's materialized dependencies — which makes §5.1's "IR → repo layout" transform the rule
  **"drop those two trees"** and gives `submit` a test it can apply without cross-referencing
  `nori.json`. `CLAUDE.md` is read as a fallback and reported when both exist.
- **`src/core/template.ts`** — §6.5's closed language: block and inline agent conditionals, `{{else}}`,
  negation, five path variables, backtick escaping, and nothing else. Expansion runs against an
  **audience** rather than one agent.
- **`src/core/compile.ts`** — merges an ordered stack into one `ApplyRequest` per target set:
  highest-wins selection with the losing floor recorded, collisions reported naming both layers,
  per-target capability gaps, and `describeReport` for the human form.
- **`src/commands/stack.ts`** — `switchStack`, `addLayer`, `removeLayer`, `clearStack` over one
  shared read-change-resolve-compile-apply path, so removal is not a separate code path from
  writing. The stack is folder-local, in the compiled manifest.
- **`src/cli/run.ts`** — the four verbs, each with `--project`, repeatable `--agent`, `--strict` and
  `--json`. `Io` gained `cwd`.
- **`compiled.ts` gained `selected`**, the §3.4 field recording what each versioned unit resolved to
  and which layer's floor lost.
- **527 tests**, lint and build clean, and the built CLI smoke-tested through switch → clear →
  restore against a project with a hand-written `CLAUDE.md`. Fourteen behaviours were
  mutation-checked; all fourteen are caught by the test named for them.

### Decisions taken (and what they cost)

- **The cache tree mirrors the repo tree.** Cost: a skillset cannot author an inlined skill whose
  name collides with one of its own materialized dependencies. That name occupies one slot in the
  compiled output either way, so the collision was always going to be reported; this reports it a
  step earlier, where the two copies are still distinguishable. The authored copy wins.
- **Templating is per audience, not per agent.** Codex and Cursor share a root `AGENTS.md`, so a
  shared file has two readers and no branch of it can be delivered to one of them alone. Cost: a
  variable whose value differs across the audience — `{{skills_dir}}` for exactly that pair —
  expands to nothing and is reported, because picking one reader's value would put a path in front
  of an agent that cannot use it.
- **Selection is highest-wins for anything carrying a version, last-wins for anything that does
  not**, which is how §6.2's two apparently conflicting rules reconcile. Ties fall back to
  last-wins rather than becoming a third rule. A selected skill comes from the winning layer whole;
  merging two layers' copies would produce a version neither author tested.
- **The provenance header §6.2 asks for is one comment line carrying `<layer>@<version>`**, settling
  open question 9. The sentinel already names the layer, so the version is the only new
  information, and Claude Code strips block-level HTML comments from `CLAUDE.md` — now confirmed
  against its own documentation — so it costs nothing there.
- **Refusals do not fail the command.** A refusal is the designed outcome of §6.4, not an error, and
  a non-zero exit for an expected outcome teaches a caller to write `|| true`, which then also
  swallows the failures that matter. The count is loud on stderr and the array is in `--json`.
- **Capability gaps are reported only for content that exists**, so no target is told it lost
  something no layer was carrying. A subagent for Codex is a gap rather than a translation: Codex
  reads TOML with required keys nori has nowhere to get, and a markdown file in `.codex/agents/`
  would look installed and never be read.
- **A malformed `nori.json` on a directly-addressed skillset is a refusal**, where one on a unit
  inside it is a degradation. The compiled manifest records a layer's version, so a layer that
  cannot say what version it is has nothing to record. This settles the case increment 1 deferred.
- **The `.gitignore` block (§6.3) is deferred**, and it is the one spec line this increment leaves
  unimplemented. It is the only thing here that writes into a file the user has committed, and the
  research turned up two credible alternatives that had not been weighed — a nested `<dir>/.gitignore`
  containing `*`, which pytest and husky both ship and which needs no ownership of the parent, and
  `.git/info/exclude`. The rule that does fall out cleanly and should survive: ignore paths nori owns
  outright, never a path it merely holds a block in.

### Fixed at the root, in increment 3's code, before anything was built on it

Each was reproduced against the built modules first, and each now fails when the fix is reverted.

- **`canonicalBody` was not a fixed point, so a block body ending in a blank line refused itself for
  ever.** It stripped one trailing newline, so `"hello\n\n"` became `"hello\n"` on the way in and
  `"hello"` on the way out — a digest the reader can never reproduce, after which the block could be
  neither updated nor cleared. Joining per-layer sections with a blank line is the obvious way to
  build an instruction block, so this was the ordinary input. The same defect had been fixed once
  for a _single_ trailing newline; the two-newline case survived because no test had one.
- **A layer name containing whitespace appended a duplicate block on every run.** The sentinel
  pattern stops at whitespace, so the sentinel written never matched on read-back, nothing fired
  `BLOCK_UNMANAGED` because there was nothing on disk to iterate, and the append branch ran again
  for ever. Now refused by the block engine rather than trusted to every caller.
- **An empty `layer` name permanently wedged a folder.** `z.infer` erases refinements, so the record
  type-checked, `saveCompiledManifest` wrote it, and the next load failed `MANIFEST_INVALID` —
  aborting every later compile there until somebody deleted the file by hand. The manifest is now
  parsed by its own schema before it is written.

### Notable implementation traps, already handled

- Two agents sharing an output path is not a nicety but a precondition: two blocks carrying one
  layer name in a file is refused outright by `spliceBlocks`, and Codex and Cursor share
  `AGENTS.md`. Output is grouped by path _before_ anything is expanded.
- `applyOutputs` records the layer stack from the request, so `clear` cannot simply compile an empty
  stack — the recorded layers have to be threaded past the compiler, or `switch` with no arguments
  would have nothing to restore and §9's contract would quietly stop holding.
- Node's recursive `readdir` does not follow directory symlinks, so a link inside a unit cannot pull
  an unrelated tree into the compiled output. Nothing in the reader has to guard it.
- A unit's own `nori.json` is left behind on the way into a project: the Agent Skills spec gives a
  skill directory a fixed shape, and a file the agent has no use for inside it is noise.
- `--strict` had to be checked before any output was built, not after, or a refusal would still have
  paid for the whole compile.

### Caught in the test-quality review, after the tests were green

The pre-implementation review found seven tests that a stub could have satisfied — a damaged-manifest
test whose fixture never had a manifest, an agents-from-the-setting test that never set the setting, a
stdout assertion that ran against an empty array, two `toContain` assertions on a bare digit and on a
version string every layer already carried, and a negative assertion against a word the implementation
was free never to use. All seven were rewritten before any implementation existed. The post-TDD
hygiene pass then removed thirteen scenarios that a stronger level already owned and added ten closing
gaps it found, including the one exclusion rule in the reader that had no coverage at all.

### Caught in the pre-PR review, all reproduced before being fixed

The self-review found six defects the whole green suite had missed, two of them data loss. Each was
reproduced against the built CLI before anything was changed, and each now fails when the fix is
reverted.

- **One mistyped `--agent` deleted every compiled file and reported success.** The flag was cast to
  the agent type without being checked, so `switch base --agent clade` filtered down to no targets,
  compiled an empty output set, and `applyOutputs` dutifully removed everything the manifest
  claimed — exit 0, nothing on either stream. The manifest was then left naming `clade`, so every
  later command in that folder compiled for nothing too. An explicitly named target is now checked
  rather than filtered, with the same did-you-mean `config set agents` already gives. The related
  case is separated rather than merged: a _stored_ list that survives the filter empty is a client
  too old to read its own configuration and is refused, where a stored empty list stays what
  increment 2 said it was — a deliberate "compile for nothing".
- **A closed conditional nested inside an unclosed one was deleted outright.** On close, the frame's
  literal lines were never handed to its parent, so when the parent turned out to be unclosed and
  was emitted verbatim, the nested section had disappeared from both copies — the resolved one went
  into a branch body nobody read. Three lines vanished from the compiled file with the only note
  saying the outer tag "was left as literal text", which was untrue. It fires on a forgotten `{{/}}`,
  which is exactly when the author is not looking.
- **`$&` in a project path put the template marker back into the file.** Variable values were passed
  as the replacement _string_ of `replaceAll`, so `$&`, `` $` `` and friends expanded against the
  match — a directory named `p$&6` compiled to `Skills live in /tmp/p{{skills_dir}}6/...`. This is
  the v1 defect the research notes had recorded as "deliberately not adopted", reintroduced through
  a different API. Now a function replacement.
- **`clear --agent` silently narrowed the recorded targets**, so the `switch`-with-no-arguments
  restore that makes `clear` safe brought back only some of what had been removed. `clear` compiles
  nothing and has no use for a target list; it no longer accepts one, nor `--strict`, which it also
  advertised and ignored.
- **A `selected` entry from a newer nori wedged the folder**, including `clear --purge`. The entry
  schema was strict, which re-closed the door the top-level `looseObject` exists to hold open — and
  the escape hatch was behind the same read. The entry is loose now, and **`clear --purge` no longer
  requires a readable manifest**: it discards the state and says which files it could not account
  for, because a verb whose job is "get me out of this state" cannot be blocked by that state.
- **`unlayer` and `clear` in a folder nothing had been compiled into wrote a manifest**, converting
  "never compiled here" into "an empty stack was chosen" and destroying the `NO_STACK` answer that
  `switch` with no arguments depends on. Both are no-ops there now.

Five smaller things from the same review: `src/core/template.ts` contained two literal NUL bytes in
a sentinel constant, which made git treat the whole file as binary and every future diff of the
template engine unreviewable; `sha` was dropped from the recorded stack on every recompile, latent
until something writes one; `applyOutputs` erased `selected` for a caller that did not compute one;
a subagent's unread extra files were reported once per target rather than once; and a symlink or a
non-UTF-8 file inside a unit was dropped with no word said, which is the same silent-loss shape as
the rest of this list — both are named now.

---

## Increment 5 — 2026-08-16 — the `.gitignore` block, `status`, and `explain <path>`

Spec §6.3's "nori manages its own block in `.gitignore`, since it is generating gitignored output"
was the one line increment 4 left unimplemented, and it is the difference between a compile that
pollutes a repository and one that does not. `status` and `explain` then needed almost no new
machinery, since the manifest already records every path, its layer and its digest.

### Delivered

- **`src/core/gitignore.ts`** — one block named `compiled-output`, listing every path nori owns
  outright, sorted across the whole compile, each anchored with `/` and glob-escaped. Plus
  `isInGitWorkTree`, a walk rather than a subprocess.
- **`src/core/digest.ts`** — `hashBytes`, `hashText` and `readPath` moved out of `output.ts`. Two
  modules deciding independently whether a file on disk is what nori wrote is a silent-divergence bug
  this design cannot afford, so the LF-normalisation rule is stated once.
- **`src/core/drift.ts`** — `inspectCompiled`, the read-only pass that re-checks every manifest claim
  against the disk. Five states: unchanged, edited, missing, unmanaged, unreadable. It never
  recompiles, so a folder stays inspectable after its cached skillsets are gone.
- **`src/commands/inspect.ts`** — `statusOf` and `explainPath`, wired into the CLI as `status` and
  `explain <path>`.
- **`parseBlocks` learned `BLOCK_INTERLEAVED`**, settling open question 10.

### Decisions taken (and what they cost)

- **A single block of file entries, not one block per layer.** Sorting globally keeps the diff stable
  when the stack is reordered; per-layer regions would move on every reorder, inside a file the user
  reviews and commits.
- **Never a directory pattern, and never a path nori merely holds a block in.** git cannot re-include
  anything beneath an excluded directory, so `/.claude/` would make a hand-written skill permanently
  uncommittable — the loss §6.3 exists to prevent, reached by a different route.
- **The block is written only inside a git work tree**, detected by walking up for a `.git` entry of
  **either kind**, because `.git` is a file in every linked worktree and submodule. Outside one, the
  compile says so once.
- **Drift is exit 0.** A folder somebody edited is a state to report, not a failure.
- **`explain` distinguishes "not ours" from "not there"**, which is the bug `dpkg -S` has.
- **Not adopted**: `.git/info/exclude` (invisible to clones), a nested `.claude/.gitignore`
  containing `*` (only works for a directory the tool owns whole, and `.claude/` is co-owned by
  construction), and shelling out to `git check-ignore` (needs a subprocess this CLI does not have).

---

## Increment 6 — 2026-08-16 — `init`, adopting the agent config a folder already has

Spec §14 names the client's local half as the thing to build first and lists it; everything on that
list is now done except the meta-skill. §9 is the only place `init` is defined, in one clause —
"adopts existing agent config in a folder; mechanical by default, `--assist` shells out to an agent
for the fuzzy parts only" — so most of this increment was settling what "mechanical" covers.

### Delivered

- **`src/core/adopt.ts`** — `readProjectConfig`, the compile pipeline run backwards. It reads a
  project's instruction file, skills, subagents and commands out of the per-target locations in the
  §6.6 agent table and folds them into one cache entry's worth of material. Both directions consult
  the same table, so they cannot come to disagree about where a skill lives.
- **`src/core/textTree.ts`** — the shared "every text file under a directory, with symlinks and
  non-UTF-8 skipped and named" reader, extracted from `skillset.ts`'s private `unitFiles`. Two
  readers with independent policies is the divergence this codebase has already been bitten by, and
  a hand-written skill now degrades exactly as a cached one does.
- **`src/core/output.ts` gained `ApplyRequest.adopt`** — an unclaimed path already holding the wanted
  bytes is claimed rather than refused. `init` is its only caller.
- **`src/core/gitignore.ts` gained `ownedFromGitignore`**, the inverse of the entry encoder.
- **`src/core/template.ts` gained `templateMarkers`**, the distinct markers expansion would act on,
  honouring the backtick escape.
- **`src/commands/init.ts`** — the verb, ending in `stack.ts`'s `applyStack`, which is now exported
  along with `resolveAgents` so there is still one path that writes into a project.
- **659 tests**, lint and build clean, and the built CLI smoke-tested through init → clear → switch →
  reuse in a second project → a second init in the same folder. Nine behaviours were mutation-checked;
  all nine are caught by the test named for them.

### Decisions taken (and what they cost)

- **`init` adopts _and_ compiles**, per §6.7, which lists it as a recompile trigger. This is not a
  preference: the writer refuses any existing path with no claim, so a cache-only `init` would leave
  every adopted file sitting exactly where the next `switch` wants to write, unclaimed, and the
  user's first compile would refuse all of it with no way forward. Found by reading the writer, not
  the spec.
- **Files are claimed in place; instruction prose is moved.** The adopt rule can only fire where the
  bytes already match, so it provably cannot write — but a block body can never match, because the
  compile adds sentinels and a provenance header. So the instruction file is emptied and the same run
  splices the same text back into it. Cost, stated rather than hidden: this is the one destructive
  act in `init`, and after it that file is entirely nori's, so a later `clear` deletes it. The cache
  entry is durable before anything is removed, and `switch` restores.
- **The adopt rule is opt-in per request, not a general weakening.** As a general rule it would be
  wrong: a skill somebody wrote by hand that happened to match one in a skillset would be claimed by
  an ordinary `switch` and deleted by the `clear` after it. There is a test in `stack.test.ts` that
  fails if `switch` ever starts passing it.
- **Three ownership oracles**: the compiled manifest, the sentinels, and the `compiled-output` block
  in `.gitignore`. The third looks redundant — in a fresh clone the files it names are gitignored and
  therefore absent — but it is the only one left when somebody force-adds compiled output, which is
  exactly the state in which re-adoption would silently double every skill.
- **`init` adds itself to the stack rather than replacing it.** Only what nori does _not_ own is
  adoptable, so replacing would delete the rest — including prose that an earlier `init` moved into
  an earlier layer, which had been the user's own text. The mutation that switches this on deletes
  it, and the test says so.
- **Identical content across two targets is not a collision**, because that is the ordinary state of
  a folder nori compiled for two agents. The collision key is **lower-cased**, so a cache entry can
  never hold two names that cannot coexist on macOS or Windows.
- **Everything adopts into `inlined-*`.** The forward mapping is identical for both trees, so the
  origin is unrecoverable from output, and §5.3's materialized trees mean "came from a dependency",
  which nothing here did.
- **No frontmatter or TOML parser, and no new dependency.** A skill's name is its directory's, which
  the Agent Skills spec requires the frontmatter to match anyway; a subagent's is its filename, which
  both Claude Code and Cursor treat as the identity. Nothing opens a file to find out what it is.
- **No `--assist`.** §9 defers the fuzzy half to an agent subprocess, and this CLI runs none — a
  constraint `gitignore.ts` already states about itself.
- **Adopting nothing is a failure**, naming the directories read and pointing at `new`, rather than a
  cache entry with nothing in it.

### Notable implementation traps, already handled

- `.claude/agents/` and Cursor's skills root are scanned **recursively** by the agents themselves, so
  a one-level `readdir` silently misses real content.
- Template markers in adopted prose mean one thing on disk and another after expansion. Reported,
  never rewritten — escaping automatically would edit prose on its way into a package the user is
  about to share. The consequence is honest: the compiled bytes then differ, so the adopt rule
  declines and the file is refused untouched.
- An instruction file whose sentinels are broken is refused rather than repaired, because guessing
  which prose was the user's would either drop their text or adopt nori's own.
- `gray-matter` was researched and rejected: it is frozen at 4.0.3, its `matter.cache` is a shallow
  copy so two parses of one input share a `.data` object, and it calls `eval()` on frontmatter whose
  opening delimiter is `---javascript`. Not needed here, but recorded so it is not reached for later.

### Caught before the implementation existed

The pre-implementation test review found the red-phase suite would have passed against several wrong
implementations. Three mattered:

- **The `mtime` assertion guarding "claimed without rewriting" was measurably vacuous** — identical
  200 times out of 200, because the clock is too coarse to separate a `stat` from the write after it.
  An implementation that adopted by rewriting passed. Replaced with the inode, which the atomic
  rename always changes.
- **The agent-conditional fixture was text the engine ignores.** A block tag has to be alone on its
  line; the single-line `{{#claude}}…{{/}}` the test used is passed through verbatim, so the test
  demanded a warning about text the compiler provably leaves alone.
- **`init` on a folder nori already manages was undefined**, and the test as written only passed under
  layering semantics while the design note said `switch`. Settled as layering, for the reason above,
  and pinned by a direct assertion on the resulting stack.

### Caught by the mutation sweep, after the tests were green

- **The `.gitignore` oracle had no real coverage.** Deleting it left the suite green, because the
  fixture's first skillset carried only instructions — so there were no owned files for the block to
  protect and the assertion was vacuous. The fixture now carries a skill, and the mutation fails.
- **`src/core/adopt.ts` contained literal NUL bytes** in a digest separator, which made git treat the
  whole module as binary and every future diff of it unreviewable. This is exactly the defect
  increment 4's review found in `template.ts`, reintroduced in a new file within one increment of
  being recorded. The separator is gone entirely — the digest is over a JSON encoding, which has no
  separator-collision question to answer — and a check now confirms no source file in the repo
  carries a control byte.

---

## Increment 7 — 2026-08-16 — the bundled meta-skill

Spec §14's build-order list for the client's local half is "`new`, `init`, `switch`, `layer`,
`clear`, the compile, the manifest, hash-on-write, and the meta-skill". This is the last item.
§9 defines it in one paragraph — it "teaches agents to drive the CLI … It calls the CLI rather than
reading the manifest directly, so the manifest stays an implementation detail and the agent learns
one tool instead of a file format plus a tool" — and §6.4 leans on it a second time, as where a
refusal points the reader. The design transcript (Q29) adds the four questions it must answer: what
is layered here, which layer owns this file, what did I change, and how do I push it back.

### Delivered

- **`assets/meta-skill/SKILL.md`** — the shipped skill body, added to `package.json`'s `files`.
  A pointer document rather than an enumeration: it teaches the loop (`status` → `explain` → edit
  the layer under `dir` → `switch`) and defers the flag surface to `--help`, so it cannot fall out
  of step with the tool. v1's equivalent, `nori-info`, has needed one content edit in six months for
  exactly this reason.
- **`src/core/pkg.ts`** — `installRoot`, `packageRoot` and `packageVersion`, moved out of
  `src/cli/sourceLocation.ts` so `core/` no longer imports from `cli/` to answer a question about
  its own package. The invariant that makes a package-root asset work: `src/<dir>/x.ts` and
  `dist/<dir>/x.js` sit at the same depth, so one relative expression resolves identically under
  vitest and in an install.
- **`src/core/metaSkill.ts`** — reads that directory with the existing `readTextTree` and returns an
  ordinary in-memory `Skillset`: layer `nori`, one skill `nori-skillsets`. `NORI_META_SKILL_DIR`
  redirects the read.
- **`src/core/compile.ts` gained `builtin`** — merged at the front of the list used for selection,
  floors, per-layer problems and instruction blocks, and deliberately absent from `request.layers`.
- **`src/commands/stack.ts`** supplies it exactly when the stack is non-empty, in the one function
  all five compile verbs go through.
- **`src/core/names.ts` reserves `nori`**, in the one place `new`, `init`, `readSkillset` and
  `compile` already validate through.
- **704 tests**, lint and build clean, and the built CLI smoke-tested through switch → explain →
  clear against a real git repository, plus `npm pack --dry-run` confirming the asset ships.
  Twelve behaviours were mutation-checked; all twelve are caught by the test named for them.
- **CI** gained an assertion that the packed tarball carries the asset.

### Decisions taken (and what they cost)

- **It is a layer, not a file the compiler injects.** This is the load-bearing choice. As a layer it
  goes through the ordinary selection pass, so a skillset shipping a skill of the same name simply
  wins and the collision is _reported_; as an injected file the two producers of one path would
  collide into `PATH_DUPLICATED` and nori would write neither. Ansible reached the same place from
  the other end: `ansible.builtin` is a synthetic collection precisely so a user copy can shadow it
  through the ordinary resolution path.
- **The skill unit carries no version, and that is not cosmetic.** Selection is highest-wins and a
  version present beats one absent, so a built-in declaring the CLI's version would outrank a
  skillset that pinned its own copy at `0.0.1` and quietly reinstate itself over the author's
  choice. The _layer_ carries the package version; the _unit_ does not.
- **It is kept out of the recorded stack.** `switch` with no arguments restores by resolving the
  recorded names out of the cache, and `nori` has no cache entry to resolve. This is not new ground —
  `compiled-output` is already a record-level layer name that never appears in `manifest.layers`.
  Cost, stated rather than hidden: `explain` prints `nori` with no version, exactly as it already
  does for `compiled-output`. The alternative, recording it and filtering it back out, needs the
  filter at five separate sites, which is the shape of bug increment 4's review already found once.
- **Included exactly when the stack is non-empty**, so `clear` and unlayering the last layer remove
  it through the ordinary removal path rather than a special case.
- **`--strict` ignores a collision involving the built-in.** `--strict` exists so a user can refuse
  to let nori choose between layers _they_ assembled; a collision with the built-in is always
  settled the same way and needs no decision, so failing would make a skillset that deliberately
  overrides the meta-skill impossible to compile at all under `--strict`.
- **`nori` is a reserved unit name**, so the clash is reported when somebody _names_ the thing
  rather than as an unactionable "in the stack more than once" at compile time. The message follows
  Python 3.13's shape — state the conflict, state the consequence, propose the action. Deliberately
  not a prefix rule: `nori-skillsets` and `my-nori` are fine.
- **A missing asset degrades rather than failing.** Principle 7: aborting would wedge every folder
  on the machine over a packaging defect. The defect is caught in CI instead.
- **No config key and no `--no-meta-skill` flag.** The content is inert data, a user layer already
  overrides it by name, and Claude Code offers `skillOverrides` for suppressing it without touching
  the file. Every surveyed system that shipped a coarse disable switch collected complaints that it
  was too coarse (Rust's `#![no_implicit_prelude]` has three open issues); the ones that never
  needed one — Maven's Super POM, Terraform's built-in provider — are the ones whose _override_
  story was complete.
- **No instruction block.** A skill reaches all three targets on its own, and writing into
  `CLAUDE.md` for content that needs no such place is the shape that generated years of complaints
  against `conda init`.

### Behaviour changes a user will notice

- Every non-empty stack now owns at least one file, so a compile inside a git work tree now always
  writes a `.gitignore` block — including for a skillset carrying only instructions, which
  previously owned nothing and produced none. The existing test for that case now reaches it the
  only way still possible: a build whose bundled asset did not ship.
- The compiled path list gained one entry, so `switch`'s stdout and `--json` `written` array are one
  longer.

### Notable implementation traps, already handled

- **`import.meta.dirname` needs Node 20.11**, which is _above_ this package's declared floor of
  20.10.0. `fileURLToPath(import.meta.url)` is stable since v8.5.0 and is what the existing
  `sourceLocation.ts` already used.
- **`tsc` copies no markdown into `dist/`** — by design, microsoft/TypeScript#6435. The repo already
  demonstrated it: `src/docs.md` exists and never reached the tarball.
- **A nested ignore file under a directory listed in `files` silently overrides the listing.** npm's
  own docs say a root `.npmignore` cannot override `files` "but in subdirectories it will". So the
  CI check is against the packed result rather than the working tree.
- **A fence is not an escape from template expansion**, because the engine runs before any markdown
  parser. v1 documented this and worked around it by keeping its syntax reference on the CLI's
  printing path; here the guard is a test comparing the compiled bytes to the loaded asset, which
  cannot pass vacuously the way v1's `not.toContain("{{skills_dir}}")` could.

### Caught before the implementation existed

The pre-implementation test review found **seven of the new tests were already green against an
empty implementation** — every one of them an assertion about the absence of something that did not
exist yet. Each was given the positive precondition it was missing (compile, assert the file is
there, _then_ clear and assert it is gone). Four more were rewritten: a name assertion that compared
the loader against the loader's own exported constant; a version assertion on a field that reaches
no file, message or manifest; a collision message regex that matched equally with winner and loser
swapped; and a `toContain("nori")` refusal check that any message quoting the input would satisfy.
Two were deleted as already implied by tests that existed.

The same review found four gaps with no coverage at all, now closed: that a missing asset still
lets the compile succeed _and reaches the notes_ (the natural implementation drops the problems on
the floor and nothing notices); that the asset is actually published; that the body is byte-stable
across runs and updated rather than refused when a new CLI ships a different one; and that every
verb the body names is a verb the CLI really has — checked by invoking each one's `--help` rather
than against a list kept beside it, which is what keeps the skill honest as the verb surface grows.

### Caught in the pre-PR review, all reproduced before being fixed

The self-review found three real defects the green suite had missed, plus two smaller ones. Each was
reproduced first, and each now fails when the fix is reverted.

- **The one refusal §6.4 exists to produce was the one whose stated next action was impossible.**
  Editing the compiled meta-skill gave `Promote the change into the "nori" layer, or discard it` —
  but `nori` is not a cache entry: `dir` cannot show it, `switch` refuses the name as reserved, and
  `explain` reports it with no version. Every other refusal in this system names an action the
  reader can perform. `DesiredFile` now carries whether nori contributed the file itself, and the
  built-in's refusal offers the two remedies that do exist — discard the edit, or ship a skill of
  that name in a layer of your own.
- **Every degradation in the built-in was reported twice.** The loader returned the same array as
  both `layer.problems` and its own top-level `problems`; `applyStack` pushed the second into the
  run's notes and `compile` then re-emitted the first prefixed `nori: `. Reachable whenever the
  asset directory holds a symlink or a non-UTF-8 file. Both missing-asset tests took the early
  return where no layer exists, so neither could see it. The problems now belong to the layer only.
- **`init` could adopt nori's own meta-skill.** Ownership is decided by the compiled manifest and
  the `.gitignore` block, and _both_ can be absent at once: `clear --purge` on a damaged manifest
  deletes the state directory and leaves the files, and outside a git work tree there is no ignore
  block either. In that state a second `init` copied the CLI's own documentation into the user's new
  skillset — which then permanently outranked the real one through the ordinary override path, so
  the meta-skill silently stopped updating on every upgrade for that project and for anyone who
  layered that skillset. The existing test covered only the manifest-present case. A skill by that
  name is now never adoptable, whatever the ownership records say, and it is reported rather than
  dropped silently.
- **`new Nori` sent the reader round twice**: "try nori", then "nori is reserved". The lowercase
  suggestion now checks the reserved set before proposing.
- **`NORI_META_SKILL_DIR` did not follow the repo's own env-override convention.** `paths.ts` trims,
  treats blank as unset and resolves; this did none of those, so an empty value produced
  `has no SKILL.md in , so it was not compiled in` and a relative value resolved against the working
  directory rather than the project. It is also documented honestly now: it is a seam for pointing
  nori at a different copy of its own skill, and explicitly _not_ the sanctioned way to switch the
  meta-skill off — ESLint's `--no-ignore` is the cautionary tale for documenting an opt-out that is
  not one.

Two smaller things from the same review: the built-in's name now joins the duplicate-layer guard in
`compile`, which is unreachable while `nori` is reserved but is the state `spliceBlocks` refuses
outright if that layer ever gains instructions; and `src/cli/sourceLocation.ts` had become a
pass-through re-exporting two things it did not own, so its callers now take them from `core/pkg.ts`
directly and it keeps only `sourceFile`.

### Caught by the test-hygiene review

Six tests were removed or rewritten. Three were tautologies — a loaded skill's name compared against
the loader's own exported constant, and two constants asserted against themselves. One asserted the
absence of an instruction block that no input the test controlled could produce. One duplicated
another's branch with interchangeable assertions. One exercised none of this increment's code and
was unreachable in production, since every layer reaching `compile` has already been through
`readSkillset`. The gap the same review found and closed is the one that mattered: **nothing pinned
the `--strict` exemption to the built-in _layer_ rather than to the skill's _name_** — filtering on
the name instead is a natural mis-edit that would silently drop a conflict between two layers the
user really does have to choose between, and the whole suite passed against it.

---

## Increment 8 — 2026-08-16 — `fork` and `edit`, the last two offline authoring verbs

§14's build-order list finished with increment 7, so what remained that needs no registrar is §9's
other "local, no remote" rows: `fork`, `edit` and the utility verb `completion`. `fork` and `edit`
are one increment because they are one shape — "get me a cache entry I can change" — and because each
is the other's next action: `fork` refuses a source whose manifest it cannot rewrite, and the only
useful thing to say next is where that file is.

### Delivered

- **`src/commands/fork.ts`** — copy a cache entry under a new name. Everything decidable without
  touching disk is decided first (both names, the source manifest, and the forked manifest validated
  as a manifest in its own right), so a fork that was going to be refused has created nothing. The
  destination is claimed with the same non-recursive `mkdir` `new` and `init` use, and a failure
  after the claim removes the directory again.
- **`src/commands/edit.ts`** — print the directory holding a skillset's source. With no name it
  takes the **last** entry in the folder's compiled `layers`, which is the layer whose content wins.
  It spawns no editor.
- **`src/core/skillset.ts`'s `cachedNames` is now exported.** It, not `listUnits`, is the
  did-you-mean candidate list for a skillset name: `listUnits` requires a `nori.json`, and an entry
  whose manifest is missing or damaged is exactly the one these two verbs must still find.
- **`assets/meta-skill/SKILL.md`** — step 2 of the change loop was `nori-skillsets dir`, the whole
  cache, with prose explaining how to find the right subdirectory inside it. It is now
  `nori-skillsets edit <layer>`, which is the hand-wave this verb exists to remove.
- **769 tests**, lint and build clean, and the built CLI smoke-tested through
  new → fork → edit → switch → `cd "$(sks edit)"` against a real git repository. Eleven behaviours
  were mutation-checked; the three that survived the first sweep are described below.

### Decisions taken (and what they cost)

- **`fork` is local.** Open question 19 recorded the ambiguity — §9 lists it under "local, no
  remote" while §5.1's "forked download" and §10's "import as a fork" are both remote. The tie-break
  is the older spec this one supersedes, which lists "a user can fork an existing skillset" inside
  its **local only view**, beside create, switch, layer and clear. §5.1's phrase describes what
  `submit` copies for a unit that was downloaded and then edited, not a second verb of the same name.
- **The version restarts, against the ecosystem's grain, and increment 6's stated reason for it was
  wrong.** That reason — `name@version` is the key drift and digest logic is keyed on — does not
  survive contact with the code: the sha carry-forward is keyed `name@version` and a fork's name
  differs, so `alpha@2.7.3` and `beta@2.7.3` were never going to collide. The real reason is §3.1's
  definition, "the version this will publish as": nothing named `beta` has published anything, so
  inheriting `2.7.3` would make the first tag in that unit's series assert a history of 2.7.2 and
  earlier that does not exist. Homebrew's `brew extract` carries the version over precisely because
  it is preserving a specific historical build of the same software; a nori fork is the opposite.
  `--version` is the escape hatch, and is the one flag this verb takes.
- **`owner` is dropped and the drop is reported.** §3.1 sets it once at creation and a fork is a
  creation; carrying it makes the registrar UI attribute the new unit to whoever wrote the old one.
- **Nothing records where the fork came from.** OCI's image spec is the best prior art and its shape
  is the argument against a bare pointer: it pairs a mutable `base.name` with an immutable
  `base.digest` and says the digest SHOULD accompany the name. The immutable half does not exist
  here — a local cache entry has no commit sha until `download` writes one — so a `forkedFrom` would
  be the half that goes stale, in a manifest whose fields §3.1 enumerates and CI validates.
- **Unknown manifest keys do not survive a fork, correcting this increment's own first draft.**
  `parseManifest` is a `strictObject`, so an entry carrying one is already unreadable to
  `readSkillset` and already a problem to `list`; a fork that preserved it would be the only place
  in the tool that accepted it. The draft rule had been borrowed from `config`, which has a
  deliberately open schema for the opposite reason.
- **The copy is `fs.cp` with `verbatimSymlinks: true`, not a round trip through `readSkillset`.**
  The IR reader skips symlinks and non-UTF-8 files by design, so round-tripping would silently drop
  both. `verbatimSymlinks` is load-bearing rather than defensive: node's default rewrites a
  _relative_ symlink into an **absolute** one pointing back into the source, so the fork would link
  into the entry it was forked from.
- **The `mkdir` claim is the no-clobber guard, not `fs.cp`'s `errorOnExist`.** That option was
  ignored for directory-to-directory copies until Node v25.5.0, backported only to v24.13.1 and
  v22.22.1 — all above this package's declared floor of 20.10.0.
- **No copy-to-temp-then-rename.** Go's module cache did exactly that and backed it out in 1.16,
  because on Windows the rename failed with `ERROR_ACCESS_DENIED` when an anti-virus scanner had the
  temp directory open; it uses a `.partial` sentinel instead. Cost, stated rather than hidden: a
  concurrent reader can observe a half-populated entry, which is the window `.partial` closes.
  Nothing in this client reads the cache while writing it, and a sentinel is a mechanism `download`
  should introduce when it has a reason to.
- **`edit` prints a path and starts no editor**, and the reason is stronger than the existing
  no-subprocess invariant. There is no convention that a tool prints a path when it is not on a
  TTY; the attested pattern is an interactive `edit` paired with a separately named read verb —
  `systemctl cat`, `crontab -l`, `git config --list`, `kubectl get -o yaml`, `npm root`. systemd was
  asked for precisely the TTY-conditional behaviour this would have needed and refused it by name
  ("an explicit call makes more sense then to make an explicitly interactive operation magic in some
  cases"), shipping `systemctl edit --stdin` two years later. Cost: `edit` is one word longer to use
  than v1's, which opened VS Code.
- **`edit` does not go through `readSkillset`.** A cache entry whose manifest is damaged or missing
  is precisely the one somebody needs to open, so `edit` validates the name, resolves the directory,
  and checks it is a directory. `fork` refuses that same entry, because it has a manifest to rewrite.
  The asymmetry is deliberate and both sides are pinned by a test.
- **`edit` with no name takes the top layer, not the whole stack**, so a single line is always safe
  to substitute — `cd "$(sks edit)"` works in both forms. `status` already reports the whole stack.

### Notable implementation traps, already handled

- **`fs.cp`'s `force` defaults to `true`**, so an unguarded `fs.cp(src, dest, {recursive: true})`
  onto an existing name silently merges and overwrites. It is passed as `false` here, though the
  `mkdir` claim means nothing observable depends on it — which the mutation sweep proved, and which
  the comment now says rather than overclaiming.
- **`fs.cp` has no atomicity and no rollback**: a throw mid-walk leaves a partly populated
  destination, which is why the rollback is written by hand.
- **`fs.cp` is Stability 1 (Experimental) on Node 20**, this package's declared floor, and became
  stable in v22.3.0. Every option used here has existed since v16.15.0.
- **An invalid name out of the compiled manifest is not a usage error.** `edit`'s no-name form can
  reach a `layers` entry that no longer validates, via a hand edit or an older client; telling the
  user to fix an argument they never typed would be wrong, so `usage` follows where the name came
  from rather than what is wrong with it.

### Caught by the pre-implementation test review

The review found **two tests that were green against zero implementation**: both asserted only
`exitCode === 2`, which is also what commander returns for an unknown command — so "this verb does
not exist" and "this verb rejected the name" were the same observation. Both now assert the error
code under `--json`. Four more would have passed against a plausible wrong implementation:

- **Every multi-layer stack in the increment was `alpha, omega`**, so alphabetical order and compile
  order agreed and `layers.sort().pop()` would have passed the test that exists to pin "last wins".
  The stacks are now compiled in reverse alphabetical order, which is the guard `inspect.test.ts`
  already codified with a comment for the same reason.
- **`listUnits` cannot see the residue these tests claimed was absent.** Two tests asserted "creating
  nothing" via the unit listing, which skips both directories with no manifest and entries whose
  manifest is invalid — the exact two states a wrong implementation would leave behind. They use
  `readdirSorted` now.
- **Every manifest assertion was a partial match**, so an implementation writing a `forkedFrom` field
  would have passed the test whose whole point is that nothing records the source. One `toEqual` over
  the fork's entire manifest now pins the key set.
- **`dropped` was only ever asserted positively**, so a hardcoded `["owner"]` passed. A fork of a
  source with no owner now asserts it is empty.

Empty stubs were then written deliberately before the real implementation: all 41 command tests and
all 24 CLI tests failed against them, so no assertion in the increment was green before the behaviour
existed.

### Caught by the mutation sweep, after the tests were green

Three of eleven mutations survived the first sweep. Two were untested branches, now covered: `edit`
accepting any directory entry rather than a directory (a plain file in the cache), and the
usage-versus-run distinction for a name that came out of the manifest. The third —
removing `force: false` — survived because it is genuinely unreachable behind the `mkdir` claim; the
option stays, and the comment and the noridoc were both rewritten to stop claiming it is the guard.

### Behaviour changes a user will notice

- The bundled meta-skill's change loop now names `edit` where it named `dir`, so an agent following
  it gets one directory instead of the cache root plus instructions for finding the right
  subdirectory. The skill body changed, so the first compile after upgrading rewrites that file —
  which is the ordinary content-update path, not a refusal.

---

## Increment 9 — 2026-08-17 — `completion`, the last verb that needs no registrar

Spec §9 lists `completion` beside `dir` under **utility** and says nothing else about it, so the
brief was the CLI's own contract plus v1's failures — which turned out to say a great deal.

The reframing fact, found before anything was written: **an agent never presses Tab.** It emits a
whole command line at once, so readline never runs and `COMP_WORDS` is never populated, and agent
harnesses run commands through a non-interactive `bash -c`, which does not read `~/.bashrc` at all.
Searching the agent-CLI literature for an argument either way found silence rather than opposition;
the most substantive piece prescribes exactly the four things this CLI already does and never
mentions completion. So this ships as a **human affordance and is documented as one**. That is not a
reason to skip it — §9 lists it, and a developer installs this from npm into their own shell — but it
is the reason not to spend an agent-facing feature's budget on it.

### Delivered

- **`src/cli/commandTree.ts`** — `describeProgram` walks the live commander tree into plain data.
  It goes through `createHelp()` + `visibleCommands`/`visibleOptions` rather than the raw
  `commands`/`options` arrays, which is not interchangeable: the raw arrays include commands the CLI
  hides and omit both `help` and `-h, --help`, because commander materialises those lazily the first
  time help is rendered. Commander also adds a `help` under _every_ command with subcommands, so
  `config help` is in the tree and is completed.
- **`src/commands/completion.ts`** — the generator, pure and commander-free. It owns the
  `CommandNode` types, so `cli/` imports them downward and `commands/` still imports nothing from
  `cli/`. Refuses an unknown shell with `UNKNOWN_SHELL`, `usage: true`, the accepted set in the
  message and a did-you-mean, matching `config`'s `UNKNOWN_KEY`.
- **`src/core/pkg.ts`'s `packageBinNames()`** — the three installed names are read from
  `package.json` rather than typed into the generator. v1 typed them, which is the same drift class
  that cost its command list ten entries.
- **`src/cli/run.ts`** — `buildProgram` is now exported, because the generator's input is the tree
  this CLI registers. stdout is the script and nothing else, so `eval "$(…)"` is safe; the install
  instruction joins the learn-more pointer on stderr, where a command substitution does not see it.
- **CI installs zsh**, and the engines-floor smoke run pipes the generated script through `bash -n`.
- **864 tests**, lint and build clean, and the built CLI smoke-tested end to end: a real cache, a
  real `sks` on `PATH`, and a real bash completing `sks layer <TAB>` to the two skillsets in it.

### Decisions taken (and what they cost)

- **Structure static, values dynamic — neither of the two industry shapes.** A pure `__complete`
  callback (cobra's, which kubectl, gh, docker and npm all copy) makes staleness structurally
  impossible, but it costs ~24 ms of Node bootstrap on _every_ Tab including verb-name completion,
  and it needs a hidden subcommand plus a directive bitmask — roughly 300 lines of shell protocol —
  inside a CLI whose contract is that every command is enumerable and every error names the next
  action. A pure snapshot goes stale on two clocks: verbs change on upgrade, skillset names change
  every time somebody runs `new`. So the tree is baked in at generation time and the skillset list
  alone is fetched at completion time. Measured before choosing: bare `node` floors at 18 ms, `node`
  plus commander at 24 ms, an `eval` line in a bash rc costs 35 ms per shell start against 1 ms for
  a sourced file. **Cost, stated rather than hidden: `list`'s stdout is now a compatibility surface**
  — a script already on a user's machine parses it, so changing that format breaks installed scripts.
- **No `compgen -W`, anywhere, and no `eval`.** The bash manual is explicit that the `-W` word list
  undergoes command substitution, and it was verified locally that `compgen -W '$(…)'` runs the
  command. This is not theoretical here: `cachedNames` returns raw directory names and deliberately
  does not validate them, so a directory named `$(…)` is attacker-influenceable input reaching a
  completion script. That is CVE-2026-25063 exactly — a Gradle task description containing backticks
  ran when Tab was pressed in that directory, and the fix removed `compgen -W` rather than escaping
  into it. Prefix matching is `[[ $candidate == "$cur"* ]]`, literal in both operands. `compgen -d`
  and `-f` stay, because they _generate_ names rather than evaluating a list they were handed.
- **The value tables are explicit, and a test makes drift unmergeable.** Argument names cannot decide
  this — `<name>` is an existing skillset for `edit`, `layer` and `unlayer`, and a _new_ one for
  `new`, `init` and `fork`'s second argument — so a table keyed by command path is unavoidable. v1's
  defect was not that it had a table; it was that nothing noticed the table drifting. `unmappedValues`
  reports every command path, argument slot and value-taking flag the tables miss, and a test asserts
  it is empty against the real program.
- **One script, every bin name, and the callback names none of them.** `complete -F _nori_skillsets
nori-skillsets nori-skillset sks`, and inside it `${COMP_WORDS[0]}` / `$words[1]`. Cobra's comment
  states the reason exactly: calling the invoked word rather than the tool "allows handling aliases".
  It also makes a build that is not on `PATH` work, which v1's hardcoded `nori-skillsets` broke.
- **zsh serves both install modes from one artifact**, with `#compdef` on the first line and clap's
  `$funcstack[1]` guard at the bottom. **`compdef` is left unguarded on purpose**: the hardened
  `(( $+functions[compdef] )) && compdef …` form turns "you have not run `compinit`" into a silent
  no-op, where `compdef: command not found` is ugly but is the error whose fix is one line.
- **No `_arguments`.** Both shells share one walk. v1 wrote zsh's half against `_arguments` and it
  acquired a global-`state` bug (it omitted `local context state line`) _and_ a set of branches that
  had drifted from the bash ones — `clear` was offered by one script and not the other.
- **bash and zsh, not fish.** fish is genuinely the cheapest of the three to emit and the only one
  where dynamic completion is a one-liner, but it would be a third generator that neither this
  machine nor CI could execute, and untested shell that gets `eval`ed is the thing this increment
  exists to avoid.
- **`completion <shell>` positional, kubectl's shape**, not `gh`'s `-s/--shell` — which additionally
  sniffs whether stdout is a TTY and silently defaults to bash when it is not, behaviour this repo's
  CLI skill forbids outright.
- **The script is generated in TypeScript rather than shipped from `assets/`.** The meta-skill's
  asset argument does not transfer: that file is prose compiled into projects unchanged, whereas the
  whole point here is that the command list is derived.

### v1's completion, verified line by line, is worse than this document recorded

Both claims increment 8 made about it were checked against the v1 source and both were wrong in
detail; the corrections are in place above.

- The stale command list omits **ten** registered commands, not four.
- "Unreachable branch" is the wrong framing. The orphaned branch is `fork-skillset)`, and that _is_
  reachable via a live hidden alias. The real defect is its mirror image: the **visible** `fork` has
  no branch at all, and `clear`, `clear-current` and `syntax` are offered with none either.
- Increment 1's stated reason for v1's `list` exit code mattering was wrong. v1's script never
  inspects it; the real failure was that `@clack/prompts`' `log.error` writes to **stdout**, so
  `2>/dev/null` could not suppress the empty-cache banner and five words of prose were offered as
  skillset candidates.

### Caught by the pre-implementation test review

The review found **twelve tests that would have passed against a plausible wrong implementation**,
and the worst of them is the one this increment was most at risk of repeating:

- **The zsh script had no behavioural coverage at all, and failed open.** `test.skipIf(!zshInstalled)`
  turns a missing shell into green, and a zsh "script" that was nothing but a comment block listing
  the command names passed _every_ assertion in the suite. That is v1's defect reproduced exactly —
  its one zsh test skipped itself into permanent green and its zsh script was never syntax-checked in
  its whole life. A missing shell is now a **hard failure at import**, CI installs zsh, and a
  `compadd`-standing-in harness drives the zsh script through the same fifteen cases as bash.
- **The drift guard was vacuous.** `unmappedValues(realTree())` being empty says nothing if
  `describeProgram` returns an empty tree. It now asserts the tree contains the CLI's verbs first.
- **Three tests jointly encoded a `help` grammar the CLI does not have** — commander adds `help`
  under every parent, and `config help get` is already an asserted-working invocation — which would
  have pushed the implementation toward a wrong special case in its first hour.
- **The bash harness never observed the function's exit status or stderr**, so a completion that
  sprayed `command not found` across the user's prompt would have passed. It now propagates the
  status and fails on any stderr.
- **The tests could read the developer's real `~/.nori`.** Anyone who has run `npm link` has a real
  `sks` on `PATH`; the scripts now run with their own `NORI_HOME`, `HOME` and a narrow `PATH`.
- **The hostile-payload test could not tell "safe" from "the payload never fired"**, so it now runs a
  control proving `$(touch …)` is live in that environment before asserting the script did not fire it.

### Caught by the mutation sweep, after the tests were green

Sixteen mutations, three survived the first sweep and all three were genuine test gaps:

- **Never stepping over a flag's value survived**, because the test used `switch [names...]` — a
  variadic verb, where miscounting the position lands on the same answer. It now uses
  `fork <source> <name>`, whose second argument means something else.
- **Offering subcommands at every argument position survived**, because no test typed a word that was
  not a subcommand at a command that has some. `config bogus <TAB>` now asserts silence.
- **Dropping zsh's `#compdef` header survived**, because nothing tested the `fpath` install path at
  all. Two tests were added: the first line names every bin, and sourcing the script really calls
  `compdef` with the function and all three names.

### Behaviour changes a user will notice

- `nori-skillsets completion bash` and `completion zsh` exist, and `--help`'s command list now names
  them. Nothing else changed shape: this increment adds a verb and touches no other verb's output,
  exit code or JSON.
- A user upgrading from v1 keeps whatever v1 completion they installed. The two function names differ
  (`_nori_skillsets` here, `_nori_skillsets_completions` in v1), so regenerating and re-sourcing
  replaces the registration cleanly.

## Increment 10 — 2026-08-17 — `export`, a skillset as a Claude Code plugin

Spec §6.8 in two sentences — "a skillset should also be installable directly as a Claude plugin, as
a separate distribution path. Layering does not apply in that mode" — descending from one line of
the transcript. It is the **last unbuilt piece of §6**, which §14 names as the whole local half to
build before any registrar work, and it was the only remaining §6 item: the string "plugin" appeared
nowhere in the source, the docs, or this file. `download` is still the first thing needing a
registrar, and building it would mean inventing the registrar's HTTP contract rather than the
client's.

Everything below marked _verified_ was checked against a locally installed **Claude Code v2.1.233**,
not read off a page.

### Delivered

- **`src/core/plugin.ts`** — `buildPlugin(skillset)`, pure, touches no filesystem. Mirrors
  `compile.ts`'s place in the pipeline without reusing any of it: layering not applying means no
  stack, no selection, no cross-layer collisions, no compiled manifest and no managed blocks.
- **`src/commands/export.ts`** — reads the cache entry, claims the destination, writes. Deliberately
  not `applyOutputs`, which loads a compiled manifest on entry and saves one on exit unconditionally
  and would plant a `.nori/` tree inside the plugin payload.
- **`src/cli/run.ts`** — `export <name> <dir>`, with the destination resolved against `io.cwd` in the
  CLI layer, since nothing below it may call `process.cwd()`.
- **924 tests**, lint and build clean. The full suite ran with **both real shells for the first time
  on this machine** — see below — and the exported plugin was put through
  `claude plugin validate --strict`, which passes.

### The vendor's own validator does not catch the one mistake that matters

Components live at the **plugin root**; only `plugin.json` goes under `.claude-plugin/`. The
reference says so, and then: **a plugin built with `skills/` and `agents/` inside `.claude-plugin/`
was verified to print `✔ Validation passed`.** So the obvious external oracle is silent on precisely
the error that produces a plugin which installs, reports success, and is never read — this repo's
recurring failure mode. The layout is therefore asserted here, by an exact path-set equality rather
than a subset check, so a stray file cannot appear unnoticed either.

### The instruction prose has nowhere to go, and that shaped the increment

A skillset's `AGENTS.md` is its centerpiece — the thing §6.2's ordered concatenation exists to merge
— and the plugin format has no slot for it. A root `CLAUDE.md` is documented as not loaded, and is
worse than inert: it draws a `validate` warning, so under `--strict` it _fails the build_. Every
plausible manifest spelling was probed and rejected as unknown — `instructions`, `context`,
`systemPrompt`, `rules`, `memory`, `claudeMd`.

The docs prescribe the answer ("to ship instructions that load into Claude's context, put them in a
skill"), so the prose becomes `skills/instructions/SKILL.md` with generated frontmatter, and the
change is reported every time. **The cost is stated rather than hidden: a skill loads when the agent
judges it relevant, where an instruction file is always in context.** Dropping it and reporting a gap
was the alternative and it loses — a skillset whose value is its instructions would export to an
empty plugin. The two mechanisms that would preserve always-on prose were both rejected on evidence
and are recorded in RESEARCH-NOTES so the question is not reopened from scratch.

### Decisions taken (and what they cost)

- **`export`, not `pack`.** Every surveyed `pack`/`package` verb emits exactly one archive file —
  npm, cargo, helm, vsce, maven, and Anthropic's own `mcpb pack`, which is the closest analogue and
  still takes a directory in and produces an archive out. `docker save` versus `docker export`
  supplies the tie-break and is exactly this case: `save` is native and round-trippable, `export`
  converts into a foreign representation, one way. Not `publish` (means "upload to a registry"
  everywhere, and §5.2 owns that word); not `plugin` (no tool uses the artifact noun as a bare verb,
  and it would spend a token this CLI may want as a noun namespace).
- **It never deletes anything, and that is structural rather than careful.** `export` creates its
  destination and refuses an existing one, so there is no state in which a delete is reachable. The
  evidence is unusually strong: Jekyll documents that it removes files it did not create, MkDocs
  erased a user's home directory and another's `.git` and to this day mitigates with a skip-dotfiles
  heuristic, Hugo chose never-clean as its default after the same reports, and clean-webpack-plugin
  deleted outside the project with its safety flag explicitly `false`. **Cost, stated rather than
  hidden: there is no `--force`, so re-exporting in place means removing the old directory first.**
  The counter-evidence is real — `dotnet publish` never cleans and has a decade of stale-output bug
  reports — which is why the one `fs.rm` that exists unwinds only the directory this run created,
  when a write throws part way, so a retry is not blocked at a path the user never made.
- **A name nori accepts is not always a name a plugin can carry, and the export refuses rather than
  rewrites.** `validateUnitName` permits `.` and `_`; a plugin name wants `[a-z0-9-]`. Transliterating
  collides — `foo.bar` and `foo_bar` both become `foo-bar` — and silently renaming changes the
  `/name:skill` prefix an agent sees. `NAME_NOT_PORTABLE` is `usage: true` and exit 2, decided from
  the typed name before the cache is read — the rule is fixed, so the CLI can enumerate it up front,
  which is the line increment 2 drew and this follows. **Cost: a user with a cache entry named
  `foo_bar` must `fork` it to export it at all.**
- **The variable set depends on the file kind, not just on the mode.** `${CLAUDE_PLUGIN_ROOT}`
  resolves in skill and agent content, hook and monitor commands, and named MCP and LSP fields —
  **`commands/` is not on that table.** So a command is expanded with no path variables, because a
  placeholder written there would sit in the file as a literal that never expands, which reads as a
  resolved path and is not one. `skillsets_dir` is unanswered everywhere: it names the exporting
  machine, and a plugin is redistributable.
- **Notes carry a code as well as prose**, the discipline failures already use. The pre-implementation
  review is what forced this, and it was right — see below.
- **No `--target` flag and no `marketplace.json`.** §6.8 names one format, and a flag with one
  accepted value is speculative generality. The directory is installable without a marketplace two
  ways, both verified: `claude --plugin-dir <dir>` for a session, and the `@skills-dir` convention —
  any folder under `~/.claude/skills/` carrying `.claude-plugin/plugin.json` loads "with no
  marketplace and no install step" — persistently.
- **`homepage` and `repository` are omitted.** Both are real plugin fields; `nori.json` is a
  `z.strictObject` with neither, so there is no source for them, and adding two manifest fields to
  fill two optional plugin keys would touch every read path in the codebase.

### Caught by the pre-implementation test review

The review found four tests that would have passed against an implementation producing a plugin
Claude never loads — the exact class this increment exists to avoid, reproduced inside its own test
suite:

- **The instructions test asserted only that the prose was present.** An implementation writing the
  raw text with **no YAML frontmatter at all** passed it, and a skill without frontmatter is a file
  on disk that is never offered. It now asserts the frontmatter contract the meta-skill's own test
  already established: exactly `name` and `description`, the name matching the directory, and the
  description within the 1024 the format allows.
- **Every note assertion was a regex on human prose.** `toMatch(/instruction/i)` is satisfied by a
  note saying the _opposite_ ("instructions were dropped"), and by an unrelated note the cache reader
  already emits about two instruction files. Notes now carry a code, so a test holds the build to
  `INSTRUCTIONS_BECAME_SKILL` rather than to a common English word. The inverse assertion was worse:
  `not.toMatch(/instruction/i)` passed against an implementation emitting no notes at all, and is now
  an exact `toEqual([])`.
- **The missing-parent test was vacuous by substring accident.** The parent is a path prefix of the
  destination, so `toContain(parent)` was satisfied by any message naming the destination — and the
  test pinned no `code` at all, which is the field a `--json` caller switches on.
- **The layout test checked a subset.** Filtering for `.claude-plugin/` paths meant an implementation
  that emitted _only_ the manifest and dropped every component also passed. It is now an exact set.

Two more worth recording: `at()` used `.find()`, so a build emitting the same path twice — one file
written and then clobbered by another — would have passed; and the success test asserted only that
the returned directory echoed the input, which a no-op that wrote nothing satisfies.

### Caught by the mutation sweep, after the tests were green

Fifteen mutations, **no survivors**: components nested under `.claude-plugin/`, the instructions note
losing its code, commands handed `${CLAUDE_PLUGIN_ROOT}`, `author` emitted as a bare string, the
instructions skill shipped with no frontmatter, the prose landing at the root as `CLAUDE.md`, the
plugin named from `nori.json` instead of the cache directory, the description cap removed,
`skillsets_dir` answered with the exporting machine's path, the generated skill clobbering an
authored one, the destination created recursively, the failed-write cleanup removed, the destination
left relative, the portability check removed, and the `usage` flag flattened.

### Caught in the pre-PR review, all reproduced before being fixed

- **The refusal quoted a rule it did not implement.** `PORTABLE_NAME` forbade consecutive hyphens,
  so `a--b` — lowercase letters, digits and hyphens, exactly what the message names — was refused
  with the advice to fork it under a hyphenated name it already was. Reproduced against the built
  CLI, and the worst kind of error message: one whose stated next action has already been taken.
- **A subagent's extra files were dropped in silence, and a comment said they were not.** The comment
  was adapted from `compile.ts`, where the same drop pushes a problem, and the note never came with
  it — so `switch` told a user what it dropped and `export` did not, for identical input. The docs
  written in the same commit claimed everything lossy arrives as a note, which made it three places
  disagreeing with the code. It now reports `SUBAGENT_FILE_DROPPED`.
- **The exit-code justification was factually wrong.** `NAME_NOT_PORTABLE` was exit 1, justified in
  three separate documents as "a property of the cached entry rather than of what was typed" —
  but `readSkillset` returns the name it was given, so the check was always a pure function of argv.
  It is now checked before the cache is read and is exit 2, and the ordering has a second benefit:
  `export with.dot` no longer answers `SKILLSET_NOT_FOUND` and sends the reader off to check a
  spelling that could not have worked under any spelling. Nori's own name rule runs first, so
  `Alpha` is still `INVALID_NAME` rather than an offer to fork it.
- **`commands/export.ts` called single-argument `path.resolve`**, which asks what the working
  directory is — in the one layer that the docs added in the same commit say may not. It was dead on
  the CLI path, since `run.ts` already resolves against `io.cwd`, and live only for a test that had
  been written to exercise it. The resolve is gone, and `run.ts`'s is now tested by running the CLI
  from a controlled directory: changing it to `path.resolve(dir)` had passed all 924 tests while
  breaking every real relative destination.
- **`data.notes` carried two different shapes across the JSON contract.** Every stack verb emits it
  as an array of strings; `export` emitted objects. One key name with two shapes is a trap in the one
  output an agent parses, so export's is `data.conversion`.
- **The module header claimed "there is no state in which it deletes anything"** while the module
  contains an `fs.rm`. The true claim — it never removes anything it did not make in the same call —
  is what the noridocs already said, and is now what the header and the README say too.
- Smaller: `PARENT_MISSING` gave one sentence to two causes with different remedies and is now two
  sentences under `PARENT_UNUSABLE`; an unwritable parent reached the user as a bare errno and is now
  `DESTINATION_UNWRITABLE`; `"Ship it!"` became `"Ship it!."`; and a blank description was dropped
  from the skill and kept in `plugin.json`.

### Caught by the test-quality reviews

The pre-implementation review is recorded above. The post-green review found four more, three of
them coverage gaps that a wrong implementation would have walked straight through:

- **The trigger clause was unasserted.** Deleting `Use when working in a project that uses …` — the
  clause that is the whole reason the skill is ever offered — passed the entire suite, because one
  test checked the key existed, one checked the length, and one checked the declared text survived.
- **The unresolved-marker note's path attribution was unasserted.** Dropping the `${path}:` prefix,
  the only thing telling a reader _which_ file has an unanswered variable, passed.
- **Nothing proved `dependencies` stays out of `plugin.json`.** The exact-key-set test's fixture
  had none, and a recognised plugin field of the wrong type is a load failure.
- **One test could not fail.** "Asks for each path exactly once" used a fixture whose four paths have
  pairwise-distinct prefixes, and compared a value to a derivation of itself; the duplicate-path
  guard lives in the `at()` helper that ~15 other tests already go through. Removed rather than
  patched.

### zsh, and a suite that had never fully run here

`src/cli/completionShell.test.ts` throws at import when bash or zsh is missing — increment 9's
deliberate refusal to skip into green — and zsh was not installed on this machine, so **the 46
real-shell completion tests had never once executed here**, including the exact-`VERBS` equality that
this increment's new verb has to satisfy. Installing it needed no root: `apt-get download` plus
`dpkg -x` into a user directory, then a wrapper on `PATH`, because the unpacked binary's compiled-in
module path names `/usr/lib` and **`MODULE_PATH` in the environment is ignored** — `module_path` has
to be set inside the shell, which the wrapper does by prepending it to the `-c` script. All 924 tests
now pass locally, both shells included. CI installs zsh properly and was never affected.

### Behaviour changes a user will notice

- `nori-skillsets export <name> <dir>` exists, and `--help`'s command list names it. Nothing else
  changed shape: this increment adds a verb and touches no other verb's output, exit code or JSON.
- A completion script generated before this upgrade will not offer `export` until it is regenerated,
  which is the snapshot behaviour increment 9 already documented.

## Increment 11 — 2026-08-19 — `init --assist`, wiring the agent subprocess

The WIP commit (905062f) introduced `src/core/assist.ts` — the module that spawns a coding agent
to answer the fuzzy questions adoption cannot settle mechanically (naming, description, collision
resolution) — and its full test suite. It also added failing tests in `init.test.ts` and
`run.test.ts` for the feature, but never wired the module into `initProject` or the CLI layer.
This increment completes that wiring.

### Delivered

- **`src/commands/init.ts`** — `name` is now optional in `InitOptions`; when absent, `--assist`
  must be given. After `readProjectConfig()`, when `assist` is set, an `AssistQuestion` is built
  from the adopted material and passed to `requestAssistance()`. The agent's answer provides
  name (if not typed), description, and collision choices. `applyCollisionChoices()` replaces the
  first-seen default with the agent's pick before writing the cache entry. `writeCacheEntry()`
  now accepts an optional `description` and includes it in `nori.json` (following `new.ts`'s
  pattern of omitting undefined optional fields). `InitSuccess` carries `assist?: AssistOutcome`.
- **`src/cli/run.ts`** — `init`'s argument is `[name]` (optional) instead of `<name>` (required).
  `--assist [engine]` is registered via commander's `Option` class with `.preset("claude")`, so
  bare `--assist` means Claude and `--assist codex` means Codex. Engine validation with
  `nearestMatches` runs in the action handler before `initProject`. The JSON outcome includes an
  `assist` key when the flag was used, carrying engine, name, description, and notes.
- **`src/commands/completion.ts`** — `--assist` added to `OPTION_VALUES` (as `"none"`) so the
  completion test's drift-detection check stays green.
- **`src/cli/run.test.ts`** — Fixed parse error at line 1051 (extra `});` closing bracket that
  prevented the entire file from parsing).
- **`src/commands/init.test.ts`** — Fixed the degradation comparison test to use the same
  skillset name in both runs (with separate `TmpHome` instances) so project snapshots match.
- **986 tests pass, 31 test files, 0 failures.** All existing tests remain green; the 8 new
  `--assist` tests (5 in `init.test.ts`, 3 in `run.test.ts`) that were previously failing now
  pass.

### Behaviour changes a user will notice

- `nori-skillsets init` now accepts `--assist [engine]` to delegate naming, description, and
  collision resolution to a coding agent (claude or codex).
- The `name` argument is optional when `--assist` is given; the agent supplies one.
- `--json` output includes an `assist` key when the flag was used.
- A completion script generated before this upgrade will not offer `--assist` until regenerated.

## Increment 12 — 2026-08-19 — `login`, `logout`, and the `new` exit-code fix

The local half is complete. Every remote verb needs credentials. This increment adds the two verbs
that store and clear them, plus a long-standing exit-code inconsistency (open question 25).

### Delivered

- **`src/core/credentials.ts`** — Credential storage module, structurally mirroring `config.ts`.
  Schema is `z.looseObject({ registrar: z.string().optional(), token: z.string().optional() })`,
  preserving unknown keys from future versions. Provides `loadCredentials`, `saveCredentials`,
  `resolveCredentials`, and `clearCredentials`. File is `~/.nori/credentials.json`, separate from
  config to prevent token leakage via `config list`. Permissions are 0o600 on Unix. Atomic writes
  via `writeJsonAtomic` with guard-read-before-write.
- **`src/core/paths.ts`** — Added `credentialsPath(env)`.
- **`src/commands/login.ts`** — `login({ registrar, token }, env)` stores both in credentials.json
  via `saveCredentials`. Returns `{ ok: true; registrar; path }` or failure. Does not validate the
  token or URL — that happens at use-time in the remote verbs.
- **`src/commands/logout.ts`** — `logout(env)` calls `clearCredentials` to remove the file. Returns
  `{ ok: true; path }`. Succeeds when no credentials exist.
- **`src/cli/run.ts`** — `login` registered with `--registrar <url>` (required) and `--token <token>`
  (required), both via `requiredOption`. `logout` registered with no arguments. Both have `--json`
  and source-file pointers. `loginOutcome` maps the result to the standard `Outcome` type.
- **`src/cli/run.ts`** — `new`'s failure branch now maps `INVALID_NAME` to `EXIT_USAGE` (2) instead
  of the default `EXIT_FAILED` (1). Three existing tests updated to match.
- **`src/commands/completion.ts`** — `login: []` and `logout: []` in `ARGUMENT_VALUES`;
  `"--registrar": "none"` and `"--token": "none"` in `OPTION_VALUES`.
- **`src/testing/verbs.ts`** — `"login"` and `"logout"` added to `VERBS`.
- **`resolveCredentials(env)`** — Checks `NORI_REGISTRAR` and `NORI_TOKEN` env vars first, falls
  back to file. Standard CI/CD override pattern. Remote verbs will call this function.
- **1023 tests pass, 34 test files, 0 failures.** 37 new tests added across `credentials.test.ts`,
  `login.test.ts`, `logout.test.ts`, and `run.test.ts`.

### Behaviour changes a user will notice

- `nori-skillsets login --registrar <url> --token <token>` stores credentials.
- `nori-skillsets logout` clears them.
- `NORI_REGISTRAR` and `NORI_TOKEN` env vars override stored credentials.
- `nori-skillsets new <invalid-name>` now exits 2 (usage error) instead of 1 (runtime failure).
- A completion script generated before this upgrade will not offer `login`, `logout`, `--registrar`,
  or `--token` until regenerated.

---

## Increment 13 — 2026-08-19 — `download`, the first remote verb

The first verb that talks to the registrar. Resolves a unit (skillset, skill, or subagent) via the
v1 registrar's npm-packument-compatible API, downloads its tarball, verifies SHA-1 integrity, and
extracts it into the local cache. This is what makes materialized dependencies real — until it
exists, every `skills/` and `subagents/` path the compiler reads is only reachable by hand.

### Delivered

- **`src/core/registrar.ts`** — HTTP client for the v1 registrar. Three exports:
  - `parseDownloadSpec(input)` parses `name`, `name@version`, and `name@latest` specifiers.
    Rejects empty strings, trailing `@`, invalid semver, and version ranges.
  - `resolveUnit(spec, env, fetcher?)` resolves a unit by trying the skillsets → skills → subagents
    endpoints in order. Returns the name, type, version, tarball URL, and optional shasum. Checks
    credentials first (NOT_LOGGED_IN), validates the name (INVALID_NAME), handles 404 cascades
    (NOT_FOUND), missing versions (VERSION_NOT_FOUND), and network errors (NETWORK_ERROR).
  - `fetchTarball(url, token, fetcher?)` downloads a tarball with optional auth header. Returns the
    buffer or an error (HTTP_ERROR, NETWORK_ERROR).
  - `Fetcher` type `(url, init?) => Promise<Response>` is an injectable dependency, defaulting to
    the global `fetch`. Same pattern as `env: NodeJS.ProcessEnv` — passed through, not mocked.
- **`src/core/archive.ts`** — Tarball utilities. Two exports:
  - `verifyShasum(buffer, expected)` computes SHA-1 and compares.
  - `extractTarball(buffer, destination)` writes the buffer to a temp file and extracts via
    `tar.extract({ strip: 1 })` to remove npm's `package/` prefix. Creates the destination
    directory if needed. Cleans up the temp file in a `finally` block.
- **`src/commands/download.ts`** — Download orchestration. `downloadUnit({ spec }, env, fetcher?)`
  parses the spec, resolves via the registrar, checks the cache (same version → skip, different
  version → overwrite), fetches the tarball, verifies integrity when shasum is available, and
  extracts. Returns a discriminated union with 10 possible failure codes, each classified as
  usage (exit 2) or runtime (exit 1). Cleans up the destination on extraction failure.
- **`src/cli/run.ts`** — `download` registered with `<unit>` argument, `--json` flag, and
  source-file pointer. `downloadOutcome` maps the result to the standard `Outcome` type. stdout
  is the cache directory. Skip is reported as a note.
- **`src/commands/completion.ts`** — `download: ["none"]` in `ARGUMENT_VALUES`.
- **`src/testing/verbs.ts`** — `"download"` added to `VERBS`.
- **`package.json`** — `tar` ^7.5.22 added as a production dependency (6 packages total).
- **1073 tests pass, 37 test files, 0 failures.** 50 new tests added across `registrar.test.ts`
  (24), `archive.test.ts` (6), `download.test.ts` (12), and `run.test.ts` (3 + 5 existing that
  now exercise `download` via VERBS).

### Behaviour changes a user will notice

- `nori-skillsets download <unit>` downloads a unit from the registrar into `~/.nori/skillsets/`.
- `nori-skillsets download <unit>@<version>` downloads a specific version.
- `nori-skillsets download <unit>@latest` is equivalent to omitting the version.
- If the cache already has the same version, the download is skipped.
- If the cache has a different version, it is overwritten.
- SHA-1 integrity is verified when the registrar provides a shasum.
- Requires `login` first; exits 1 with NOT_LOGGED_IN otherwise.
- A completion script generated before this upgrade will not offer `download` until regenerated.

### Design decisions

- **Try-in-order for unit type resolution.** The v2 spec has one `download <unit>` verb but the v1
  registrar has separate endpoints per type. Rather than requiring users to specify the type, the
  client tries skillsets → skills → subagents and takes the first hit. This matches npm's
  behaviour — `npm install foo` does not ask "is foo a library or a tool?"
- **Injectable `Fetcher` over mock frameworks.** The `Fetcher` type follows the same pattern as
  `env` — a parameter that tests pass and production code defaults. No mock framework needed, no
  global state mutation, no cleanup. The test creates a function that returns canned `Response`
  objects.
- **Temp file for extraction.** `tar.extract()` with `strip: 1` and a temp file is simpler and
  more reliable than streaming from a buffer. The temp file is cleaned up in a `finally` block.
- **No origin buckets.** Open question 3 remains open. The cache is flat — `~/.nori/skillsets/<name>/`.
  Two same-named units from different origins cannot coexist. This matches the v1 client.

---

## Increment 14 — 2026-08-20 — `search`, the registrar query verb

The second remote verb. Queries the v1 registrar's search endpoints so users can find units before
downloading them. Without it, `download` is usable only when the exact unit name is already known.

### Delivered

- **`src/core/registrar.ts`** — Added `searchUnits(options, env, fetcher?)`. Queries all three
  registrar endpoints (`/api/skillsets/search`, `/api/skills/search`, `/api/subagents/search`) in
  parallel using `Promise.allSettled`. Returns merged results as `SearchHit[]`, each carrying the
  type from which endpoint returned it. Optional `type` filter restricts to a single endpoint.
  Optional `limit` is forwarded as a query parameter. Partial results are returned when some
  endpoints fail but others succeed. New exported types: `SearchHit`, `SearchResult`,
  `SearchOptions`, `SearchFailureCode`.
- **`src/commands/search.ts`** — New file. `searchRegistrar({ query, type?, limit? }, env, fetcher?)`
  validates the query (EMPTY_QUERY for blank input, usage error) and the type filter (INVALID_TYPE
  with did-you-mean suggestions, usage error), then delegates to `searchUnits`. Returns the same
  discriminated union pattern as `download.ts`.
- **`src/cli/run.ts`** — `search` registered with `<query>` argument, `--type <type>`,
  `--limit <n>`, and `--json` flags. `searchOutcome` maps the result to the standard `Outcome`
  type. stdout format is `name\tdescription` (tab-separated, one per hit). Empty results are
  exit 0 with a note.
- **`src/commands/completion.ts`** — `search: ["none"]` in `ARGUMENT_VALUES`, `"--type": "none"`
  and `"--limit": "none"` in `OPTION_VALUES`.
- **`src/testing/verbs.ts`** — `"search"` added to `VERBS`.
- **1108 tests pass, 38 test files, 0 failures.** 35 new tests: `registrar.test.ts` (12),
  `search.test.ts` (11), `run.test.ts` (4 + 8 existing VERBS-based tests now exercise `search`).

### Behaviour changes a user will notice

- `nori-skillsets search <query>` searches all unit types and prints `name\tdescription` lines.
- `nori-skillsets search <query> --type skill` restricts results to one type.
- `nori-skillsets search <query> --limit 5` caps results per type.
- `nori-skillsets search <query> --json` returns `{ ok, data: { query, hits } }`.
- Empty results are a success (exit 0), not a failure.
- Requires `login` first; exits 1 with NOT_LOGGED_IN otherwise.
- A completion script generated before this upgrade will not offer `search` until regenerated.

### Design decisions

- **Parallel queries, not sequential.** Unlike `resolveUnit` (which tries endpoints in order until
  one hits), search queries all three type endpoints in parallel — the user wants everything that
  matches, not the first match. `Promise.allSettled` ensures one failing endpoint does not lose
  the results from the others.
- **Partial results over total failure.** If the skillsets endpoint returns 500 but skills and
  subagents succeed, the user gets the results that worked. Total failure (all endpoints fail)
  returns NETWORK_ERROR.
- **Exit 0 for empty results.** An empty result set is a valid answer to a query, not an error.
  This follows `list`'s precedent (exit 0 when nothing is installed) and grep's `-q` convention.
- **One verb with `--type`, not three verbs.** Spec §9 lists one `search` verb, and the type
  filter is an optional refinement, not a primary action. The v1 client searched all three types
  by default too.

---

## Increment 15 — `clone`: dep-aware sparse checkout (spec §5.4)

**Date:** 2026-08-20

### What was built

The `clone` command: `nori-skillsets clone <name>` does a blobless sparse checkout of the org
repo scoped to the named unit and its transitive dependencies. This is the third remote verb
and the first git-based one.

### New files

- **`src/core/git.ts`** — Git subprocess wrapper. Exports `GitRunner` type (DI seam, matches
  `Fetcher` for HTTP), `systemGit` (production implementation via `execFile`), `cloneSparse()`
  (blobless sparse checkout with GIT_ASKPASS auth), and `sparseCheckoutAdd()` (expand the
  checkout for transitive deps).
- **`src/core/git.test.ts`** — 9 tests covering arg passing, GIT_TERMINAL_PROMPT, GIT_ASKPASS,
  token-not-in-argv, success/failure results, and sparse-checkout add.
- **`src/commands/clone.ts`** — Clone orchestrator. `cloneUnit()` validates the name, resolves
  the repo URL from credentials, runs git clone with sparse checkout, probes
  skillsets/skills/subagents/ directories to find the unit type, reads nori.json for
  dependencies, walks transitive deps via BFS, and expands the sparse checkout. Failure codes:
  `NO_REPO`, `INVALID_NAME`, `GIT_ERROR`, `UNIT_NOT_FOUND`, `DESTINATION_EXISTS`.
- **`src/commands/clone.test.ts`** — 9 tests: success, type probing, transitive deps, all five
  failure modes, and NORI_REPO env var override.

### Modified files

- **`src/core/credentials.ts`** — Added `repo: z.string().optional()` to the credentials schema,
  added `repo` to `ResolvedCredentials`, and added `NORI_REPO` env var support in
  `resolveCredentials()`.
- **`src/core/credentials.test.ts`** — 4 new tests for repo field storage, NORI_REPO override,
  file fallback, and undefined default.
- **`src/commands/login.ts`** — Added optional `repo` to `LoginOptions`; only set when provided
  so existing credentials are preserved.
- **`src/cli/run.ts`** — Wired clone command (`clone <name>`), added `--repo` option to login,
  added `cloneOutcome` mapper.
- **`src/cli/run.test.ts`** — 5 new tests: clone missing arg, clone NO_REPO, clone INVALID_NAME,
  login with --repo, login without --repo.
- **`src/commands/completion.ts`** — Added `clone: ["none"]` to `ARGUMENT_VALUES`, `"--repo": "none"`
  to `OPTION_VALUES`.
- **`src/testing/verbs.ts`** — Added `"clone"` to `VERBS`.
- **1144 tests pass, 40 test files, 0 failures.** 31 new tests across 6 files.

### Behaviour changes a user will notice

- `nori-skillsets clone my-skillset` does a blobless sparse checkout of `my-skillset` and its
  transitive deps from the configured org repo.
- `nori-skillsets login --registrar <url> --token <tok> --repo <url>` stores the repo URL.
- `NORI_REPO` env var overrides the stored repo URL.
- Clone checks skillsets/, skills/, and subagents/ directories to auto-detect the unit type.
- Clone reads nori.json dependencies and expands the sparse checkout for transitive deps.
- Clone exits 1 with NO_REPO when no repo URL is configured.
- Clone exits 2 with INVALID_NAME for invalid unit names.
- Clone exits 1 with DESTINATION_EXISTS when the cache dir already exists.
- A completion script generated before this upgrade will not offer `clone` until regenerated.

### Design decisions

- **GIT_ASKPASS over URL embedding.** The token is passed via a temp script + env var, never
  appearing in argv or the git URL. This is the most secure option — `ps aux` and `/proc/*/cmdline`
  never see it.
- **GIT_TERMINAL_PROMPT=0.** Prevents git from prompting for credentials interactively, which
  would hang the CLI in non-interactive contexts.
- **GitRunner DI type.** Matches the `Fetcher` pattern for HTTP. Tests inject a recording stub
  that seeds filesystem state when clone is called, so no real git subprocess is needed.
- **Probe rather than ask.** Rather than requiring the user to specify the unit type, clone tries
  all three directories. This matches the registrar's resolveUnit pattern.
- **BFS for transitive deps.** Reads nori.json from the initial checkout, walks dependencies
  breadth-first with cycle detection, and uses `sparse-checkout add` to expand the checkout.
- **Repo URL in credentials.** Follows the same pattern as registrar/token: stored via `login`,
  overridable via `NORI_REPO` env var. The repo URL is separate from the registrar URL because
  clone talks to git, not to the registrar's HTTP API.
- **`--filter=blob:none --sparse --no-tags`.** Spec §3.3 requires `--no-tags`; blobless clone
  is the default sparse checkout mode since Git 2.37; cone-mode (directory-based) is the modern
  approach that replaces no-cone mode.

---

## Increment 16 — `submit`: push a skillset to the org repo for review (spec §5.1, §4)

**Date:** 2026-08-20

### What was built

The `submit` command: `nori-skillsets submit <name>` reads a skillset from the local cache,
applies the IR → repo layout transform (drops materialized `skills/` and `subagents/`
directories), sparse-clones the org repo, places files at `skillsets/<name>/`, creates a
`nori/<name>` branch, commits, and pushes. Per spec §4, a `nori/*` branch signals "in review".

### New files

- **`src/commands/submit.ts`** — Submit orchestrator. `submitUnit()` validates the name, reads
  the skillset from cache via `readSkillset`, resolves credentials for the repo URL, sparse-clones
  the org repo, copies files (filtering out `skills/` and `subagents/`), creates a
  `nori/<name>` branch, commits, and pushes. Failure codes: `INVALID_NAME`,
  `SKILLSET_NOT_FOUND`, `SKILLSET_INVALID`, `NO_REPO`, `GIT_ERROR`.
- **`src/commands/submit.test.ts`** — 17 tests covering: success (branch name, file copy for
  nori.json/AGENTS.md/inlined-skills/commands), IR→repo transform (materialized skills/ and
  subagents/ dropped), correct git sequence, branch naming, temp cleanup, and all failure modes
  (INVALID_NAME, SKILLSET_NOT_FOUND, SKILLSET_INVALID, NO_REPO, GIT_ERROR on clone, GIT_ERROR
  on push, cleanup on failure).

### Modified files

- **`src/core/git.ts`** — Added three new functions: `commitAll()` (git add -A + git commit),
  `checkoutBranch()` (git checkout -b), `pushBranch()` (git push -u origin with GIT_ASKPASS
  auth). All follow the `{ ok: true } | { ok: false; code: "GIT_ERROR"; message }` pattern.
  `pushBranch` reuses the private `buildAuthEnv` for token-safe auth.
- **`src/core/git.test.ts`** — 9 new tests for the three new git functions covering arg passing,
  GIT_ASKPASS/NORI_GIT_TOKEN when token provided, GIT_TERMINAL_PROMPT=0, token-not-in-argv,
  and GIT_ERROR on failure.
- **`src/cli/run.ts`** — Wired submit command (`submit <name>`), added `submitOutcome` mapper
  and import of `submitUnit`/`SubmitResult`.
- **`src/cli/run.test.ts`** — 3 new tests: submit missing arg, submit NO_REPO, submit
  INVALID_NAME.
- **`src/commands/completion.ts`** — Added `submit: ["skillsets"]` to `ARGUMENT_VALUES` (completes
  to local cache entries, since submit operates on cached skillsets).
- **`src/testing/verbs.ts`** — Added `"submit"` to `VERBS`.
- **1181 tests pass, 41 test files, 0 failures.** 29 new tests across 4 files.

### Behaviour changes a user will notice

- `nori-skillsets submit my-skillset` pushes the cached skillset to the org repo on branch
  `nori/my-skillset`.
- Submit validates the skillset in cache before attempting any git operations, so manifest
  problems are caught early.
- Materialized dependencies (`skills/` and `subagents/` directories) are stripped from the
  repo copy — only authored content goes to the org repo.
- Submit exits 2 with INVALID_NAME for invalid unit names.
- Submit exits 1 with SKILLSET_NOT_FOUND when the skillset is not in the cache.
- Submit exits 1 with SKILLSET_INVALID when the manifest is broken.
- Submit exits 1 with NO_REPO when no repo URL is configured.
- Submit exits 1 with GIT_ERROR when clone or push fails.
- The temp checkout directory is always cleaned up, even on failure.
- A completion script generated before this upgrade will not offer `submit` until regenerated.

### Design decisions

- **IR → repo transform = "drop `skills/` and `subagents/`".** The cache's `skills/` and
  `subagents/` directories hold materialized dependencies; everything else (nori.json,
  AGENTS.md, inlined-skills/, inlined-subagents/, commands/, extra files) is identical between
  cache and repo. This is the rule described in the `skillset.ts` module doc comment.
- **Branch `nori/<name>` per spec §4.** This signals "in review" status. The submit verb
  does not create a PR — it pushes the branch and returns the branch name. PR creation is
  deferred because the CLI doesn't know the forge type (GitHub, GitLab, etc.).
- **Reuses `readSkillset` for validation.** Rather than re-reading the manifest directly,
  submit delegates to `readSkillset` which validates name, manifest, and structure. This
  means submit inherits `ReadSkillsetFailureCode` for its failure types.
- **No Nori-Author trailer.** Per spec, the `Nori-Author:` trailer is for UI-originated
  commits. CLI submit uses the user's own git identity, so no trailer is needed.
- **`pushBranch` shares `buildAuthEnv`.** The same GIT_ASKPASS pattern used by `cloneSparse`
  ensures the token never appears in argv.

---

## Increment 17 — `promote`: inlined unit to top-level (spec §9, §9 inlining)

**Date:** 2026-08-20

### What was built

The `promote` command: `nori-skillsets promote <skillset> <unit>` takes an inlined skill or subagent
from a cached skillset and promotes it to a top-level unit in the org repo. This is the explicit
alternative to automatic unbundling (which is on the cut list in §10), and the mechanism for
externalizing a skill "the moment a second wants it" (§9 inlining section).

### New files

- **`src/commands/promote.ts`** — Promote orchestrator. `promoteUnit()` validates both names,
  reads the skillset from cache via `readSkillset`, finds the inlined unit in `inlined-skills/` or
  `inlined-subagents/`, resolves credentials for the repo URL, sparse-clones the org repo (checking
  out both the skillset directory and the target top-level directory), copies the unit files, creates
  a `nori.json` for the new unit, updates the skillset's `nori.json` to add the unit as a
  dependency, removes the inlined directory from the repo copy, creates a branch, commits, and
  pushes. Failure codes: `INVALID_NAME`, `SKILLSET_NOT_FOUND`, `SKILLSET_INVALID`, `UNIT_NOT_FOUND`,
  `NO_REPO`, `GIT_ERROR`.
- **`src/commands/promote.test.ts`** — 22 tests covering: success for skills and subagents, file
  copy, nori.json creation, manifest update with preserved existing deps, inlined directory removal,
  correct git sequence, sparse-checkout cone inclusion, branch naming, commit message, temp cleanup,
  subagent detection when both types exist, and all failure modes.

### Modified files

- **`src/cli/run.ts`** — Wired `promote <skillset> <unit>` with `--json` and source-file pointer.
  `promoteOutcome` maps the result to the standard `Outcome` type. stdout is the branch name.
- **`src/cli/run.test.ts`** — 5 CLI tests: missing first arg, missing second arg, no repo, invalid
  skillset name, invalid unit name.
- **`src/commands/completion.ts`** — `promote: ["skillsets", "none"]` in `ARGUMENT_VALUES`.
- **`src/testing/verbs.ts`** — `"promote"` added to `VERBS`.
- **1217 tests pass, 42 test files, 0 failures.**

### Behaviour changes a user will notice

- `nori-skillsets promote my-skillset my-skill` promotes an inlined skill to `skills/my-skill/` in
  the org repo on branch `nori/promote-my-skillset-my-skill`.
- Promotes subagents the same way: `promote my-skillset my-sub` → `subagents/my-sub/`.
- The new top-level unit gets `nori.json` with `version: "1.0.0"` and the correct type.
- The skillset's `nori.json` gains the unit as a dependency with floor `1.0.0`.
- The inlined directory is removed from the repo copy.
- Requires `login --repo` first; exits 1 with NO_REPO otherwise.
- Exits 2 with INVALID_NAME for invalid names.

### Design decisions

- **Two positional arguments, not one.** The spec says `promote <inlined-skill>`, but the skill
  name alone is ambiguous — two skillsets could carry the same inlined skill name. The skillset
  argument disambiguates.
- **Detects skill vs subagent automatically.** Looks in both `inlined-skills/` and
  `inlined-subagents/`, so the user does not need to specify the type.
- **Branch includes the skillset name** (`nori/promote-<skillset>-<unit>`) to avoid collisions
  when two skillsets have same-named inlined units.
- **Sparse checkout includes the target directory.** Both the skillset path and the target top-level
  directory (e.g. `skills/my-skill`) are in the sparse-checkout cone, so `git add -A` stages the
  promoted files correctly.
- **Does not modify the local cache.** Like `submit`, this operates on the org repo. The local
  cache still has the old layout until the next `download` or `clone`.
- **No PR creation.** Like `submit`, pushes a branch and reports it. The PR is at the forge.
- **Git copy, not git mv.** Git reconstructs renames from content similarity. Plain filesystem
  operations are simpler and equally effective for `git log --follow`.
- **Reuses all existing git infrastructure.** `cloneSparse`, `checkoutBranch`, `commitAll`,
  `pushBranch` — no new git primitives needed.

### Caught in review, after the tests were green

- **Promoted unit files were written outside the sparse-checkout cone.** The sparse clone checked
  out only `skillsets/<name>`, but the promoted files go to `skills/<unit>/` or
  `subagents/<unit>/`. Git 2.37+ respects the cone in `git add -A`, so these files would silently
  fail to be staged, producing a commit that updates the manifest but loses the unit's actual files.
  Fixed by including the target directory in the sparse-checkout paths. The test suite could not
  catch this because the git runner is fully mocked.
- **Branch name collided across skillsets.** `nori/promote-<unit>` did not include the skillset
  name, so promoting `my-helper` from two different skillsets would clobber the same branch. Fixed
  to `nori/promote-<skillset>-<unit>`.
- **No CLI-level test for an invalid unit name.** Every other name-validating verb had both arguments
  tested at the CLI level; promote only tested the skillset name. Added.

---

## Increment 18 — `sync`: refresh all cached units from the registrar (spec §9)

**Date:** 2026-08-20

### What was built

The `sync` command: `nori-skillsets sync` iterates every cached unit, downloads the latest version
from the registrar for each, and reports which were updated, which are already current, and which
failed. This is spec §9's "force a track refresh now" verb.

### New files

- **`src/commands/sync.ts`** — `syncCache(env, fetcher?)` composes `listUnits()` + `downloadUnit()`
  per item. Returns `SyncSuccess | SyncFailure` discriminated union. SyncSuccess carries three
  arrays: `updated[]` (name, from, to, dir), `current[]` (name, version), `failed[]` (name, code,
  message), plus `problems[]` from listUnits for broken manifests. The only SyncFailure code is
  `NOT_LOGGED_IN`.
- **`src/commands/sync.test.ts`** — 8 tests: credentials check, update with disk verification,
  current version skip, mixed updates/current, empty cache, NOT_FOUND failures, network errors
  continuing to next unit, and broken manifest pass-through.

### Modified files

- **`src/cli/run.ts`** — Wired `sync` with `--json` and source-file pointer. `syncOutcome` maps the
  result to `Outcome`; stdout is tab-separated lines (`name\tfrom -> to`, `name\tversion (current)`,
  `name\tcode`), stderr is a summary note (`3 updated, 1 already current, 1 failed`).
- **`src/cli/run.test.ts`** — 2 CLI tests: exits 1 when not logged in, succeeds with empty cache.
- **`src/commands/completion.ts`** — `sync: []` in `ARGUMENT_VALUES`.
- **`src/testing/verbs.ts`** — `"sync"` added to `VERBS`.

### Behaviour changes a user will notice

- `nori-skillsets sync` refreshes all cached units from the registrar in one command.
- Units already at the latest version are reported as "current" and skipped.
- Units the registrar cannot find are reported as "failed" without stopping other units.
- Network errors on one unit do not prevent others from syncing.
- Broken manifests (unparseable nori.json) are carried as problems, not crashes.
- Requires login first; exits 1 with NOT_LOGGED_IN otherwise.

### Design decisions

- **Composition over reimplementation.** `syncCache` calls `listUnits` + `downloadUnit` rather than
  duplicating resolution or tarball logic. This means sync inherits every improvement to download.
- **Sequential iteration, not parallel.** Deterministic output order, simpler error handling, no
  concurrent write risk. The registrar is the bottleneck regardless.
- **Exit 0 for empty cache.** An empty cache synced successfully — there is nothing to report as
  failed. Matches `cargo install --list` returning 0 when empty.
- **SyncSuccess even when some downloads fail.** The command always returns `ok: true` if credentials
  are valid. Per-unit failures go in the `failed` array, not in `ok: false`. This lets the caller
  distinguish "couldn't authenticate" from "3 out of 5 units updated, 2 failed".
- **No `--force` flag.** `downloadUnit` already compares versions and skips when current. A force
  flag would need downloadUnit changes and is not in the spec.

---

## Suggested next increment

**`sync` is done.** The remaining verbs depend on the registrar:

- **`publish`** is the write side of the registrar, needing `POST /resolve` for dependency
  resolution (§5.2, §14).
- **Dependency resolution** during compilation (§5.3's "deps materialized inline" behaviour) would
  make `download`'s cache entries usable by the compiler's dependency resolver.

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
   origins at once. Confirm before `download` makes it costly to reverse. **Still open, and now
   more expensive**: the compiler addresses a layer by its directory name, so two same-named units
   from different origins cannot both be layered.
4. **Starting version for a new unit** is `1.0.0`, matching v1. Nothing in the spec says.
5. **Should `list` show only skillsets or all three unit types?** Currently all three, so the
   answer is visible rather than assumed — but §5.3 materializes deps inline, which suggests
   skills may never be top-level cache entries at all.

Both of the two carried here since increment 1 are **settled in increment 4**: the
`~/.nori/skillsets/<name>/` tree is the repo layout plus `skills/`/`subagents/` for materialized
dependencies, making the §5.1 transform "drop those two"; and a directly-addressed unit with a
malformed manifest is refused, because the compiled manifest records a layer version and a layer
that cannot state one has nothing to record.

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

Added by increment 3:

9. ~~**What does a block's provenance header contain?**~~ **Settled in increment 4**: one comment
   line carrying `<layer>@<version>` at the top of the body. A sha joins it when `download` gives
   layers one.
10. **Should `parseBlocks` refuse interleaved prose the way `spliceBlocks` does?** It does not
    today: interleaving does not stop the blocks being readable, and refusing matters only when
    something is about to be written. But `status` and `explain` will read files through
    `parseBlocks` and will not see a problem the next `switch` will refuse on.
11. ~~**Two layers wanting the same owned path** is undefined here.~~ **Settled in increment 4**:
    `compile` groups by path before expanding anything, so `applyOutputs` sees one entry per path by
    construction, and its `PATH_DUPLICATED` refusal is now a guard rather than an undocumented
    precondition.

Added by increment 4:

12. ~~**What goes in the `.gitignore` block, and when?**~~ **Settled in increment 5**: one block
    named `compiled-output` holding every path nori owns outright, sorted and escaped, never a
    directory pattern and never a path nori merely holds a block in, written into the project's own
    committed `.gitignore` and only inside a git work tree. `.git/info/exclude` was rejected because
    it does not survive a clone, and a nested self-ignoring directory because `.claude/` is co-owned.
13. **Should compiling for Claude and Cursor together stop writing `.cursor/skills/`?** Cursor's
    documentation says it also reads `.claude/skills/` and `.codex/skills/`, so a stack compiled for
    both puts two copies of every skill in front of Cursor — the duplicate-description problem §6.2
    explicitly warns about. Declined for now because deduplicating means the agent table stops
    describing where each agent reads and starts encoding pairwise interactions between rows, on the
    strength of one undated vendor doc line.
14. **Should `{{skills_dir}}` expand to an absolute path?** v1 did, and published skillsets are
    written against that, so it is kept. The cost is that compiled output is machine-specific and a
    skillset compiled in a worktree names a path that stops existing when the worktree is removed.
15. **Is exit 0 on a refusal right?** Argued from Principle 7 and increment 2's precedent, and
    pinned by a test so a change would be deliberate. The alternative worth revisiting once agents
    are parsing the output is a third code meaning "ran, reported, did not fully apply", which keeps
    `|| true` from swallowing real failures while staying greppable.
16. **Should a compile report be its own verb?** `describeReport` currently reaches the user only as
    stderr notes on a compile. `status` and `explain <path>` are the verbs that want it, and they
    will want the structured form rather than the prose one.

Added by increment 6:

17. **Should `init` need a flag before it moves the instruction prose?** It is the one destructive
    act in the verb, and after it the user's `CLAUDE.md` is entirely nori's, so a later `clear`
    deletes the file. Nothing is lost — the prose is in the cache and `switch` restores it — but
    somebody who ran `init` expecting a read-only survey finds a committed file rewritten. The
    alternative that does not work is leaving the file alone, because then the prose exists twice.
18. **Should `init` grow a `--dry-run`?** Claude Code's `/import`, the closest prior art, has one,
    and in non-interactive mode it prints the command that would confirm the import rather than
    acting. Declined for now because `status` plus the refusal list report the same ground after the
    fact, and a flag that changes whether a command writes is a second path through the one module
    that touches a user's project.
19. ~~**What does `fork` take?**~~ **Settled in increment 8** as the local reading, on the strength
    of the older spec's local-only list. The version does reset — but _not_ for the reason recorded
    here, which does not hold: the sha carry-forward is keyed `name@version` and a fork's name
    differs, so two artifacts sharing a version was never reachable this way. The reason is §3.1's
    "the version this will publish as".
20. **What is `init --assist` for?** §9 says "mechanical by default, `--assist` shells out to an
    agent for the fuzzy parts only", and the mechanical half is now built, which makes the question
    concrete for the first time: what is left is naming, description, and deciding whether two
    disagreeing copies of a skill are really the same skill. It would also be the first subprocess
    this CLI runs, which `gitignore.ts` currently states as an invariant about itself.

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

## Previous suggested next increment (superseded)

**`download` was the suggested next increment after increment 12 and was built in increment 13.**

### Superseded

`completion` was the last one, and it is a different shape from everything built so far — generating
shell scripts rather than reading and writing files. v1's is the cautionary tale worth reading
first: its command list was hardcoded and had gone stale, omitting ten registered commands (`new`,
`config`, `register`, `upload`, `import-mcp`, `upload-skill`, `download-subagent`, `list-agents`,
`list-active`, `current`), and its per-command branches had drifted the other way too — the
**visible** name `fork` has no branch at all, so `fork <TAB>` completes nothing, and `clear`,
`clear-current` and `syntax` are likewise offered with no branch behind them. v2's root help
derives its command list from what is registered, and the same discipline is what `completion`
needs. Its one genuinely useful dynamic completion — skillset names for `switch`, `layer`,
`unlayer`, `fork` and `edit` — is already served by `list` printing bare names one per line, where
v1's needed a `sed` to strip a ` (linked)` suffix. **Built in increment 9.**

Added by increment 7:

21. **Should `status` name the built-in in its `layers:` summary line?** Every layering system
    surveyed surfaces its built-in somewhere in "what is in force here" — systemd ships
    `systemd-delta`, Yocto `bitbake-layers show-layers`, VS Code an `@builtin` filter. Nori's
    entries already carry `nori` as the owning layer per path, and `explain` names it, so the
    information is reachable; the summary line is not. Adding it means either recording the
    built-in in `manifest.layers`, which needs the layer name filtered back out at five separate
    sites, or special-casing the summary. Declined for now, recorded because the evidence that it
    is wanted is unusually consistent.
22. **Should `list` say something about a stale cache entry named `nori`?** v2 has never been able
    to create one, but an older client or a hand-copied directory could leave one, and `list` would
    print it as an offer that `switch` then refuses. This is precisely the Docker Hub `scratch`
    failure — a reserved name leaking into a surface that did not know it was reserved
    (docker/hub-feedback#1137). Not built because no such entry can exist yet.
23. **Does the meta-skill's description actually trigger?** Anthropic publishes a measurable
    methodology for this — roughly 20 eval queries split should-trigger and should-not, three runs
    each, a validation split to avoid overfitting — and none of it has been run here. The
    description is written to the documented shape (third-person capability clause, `Use when`
    trigger clause, literal terms front-loaded because both Claude Code and Codex truncate from the
    tail), which is an argument from form rather than from evidence.
24. **Should the meta-skill be suppressible?** No flag and no config key were shipped, on the
    evidence that every surveyed coarse disable switch was either retrofitted under pressure or
    complained about as too blunt, and that overriding by name already works. The escape hatches
    that exist are real ones: ship a skill of that name in a layer, or use Claude Code's own
    `skillOverrides`. Revisit only with a concrete report, and never by documenting an opt-out that
    does not actually opt out — which is ESLint's `--no-ignore` mistake.

Added by increment 8:

25. ~~**`new` disagrees with every later verb about the exit code for a rejected name.**~~ **Resolved
    in increment 12.** `new` now exits 2 for `INVALID_NAME`, matching every other verb. Three tests
    updated.
26. **Should `edit` grow an `--open` flag, or a `git var GIT_EDITOR`-style companion?** No, on
    today's evidence, but the shape worth revisiting is not the flag: it is systemd's, where the
    interactive verb and the scriptable one are separate names. If an editor launch is ever wanted
    it should be a distinct verb, and it will need git's `sh -c '<editor> "$@"'` discipline, which
    Node's `shell: true` cannot express — it concatenates, so the path would be shell-interpreted.
27. **Should `fork` exclude anything from the copy?** v1's unmerged fix had to exclude `.git`,
    `node_modules`, `.nori-version` and generated agent state, because a v1 cache entry could
    contain all of them. Nothing v2 writes into a cache entry produces any: §5.3's `download`
    materializes into the entry and §5.4's `clone` checks out somewhere else. Not pre-built, but it
    is the first question `download` and `clone` should each answer, because the failure mode is a
    fork that silently inherits the source's remote or its registrar provenance — which in v1 made
    `switch` refetch the fork's name from the source's registrar and replace the fork's directory.
28. **Is a half-populated cache entry worth closing?** `fork` populates in place behind an atomic
    `mkdir` claim, so a concurrent reader can see a partial entry. Go hit this and answered with a
    `.partial` sentinel after backing out temp-dir-then-rename over a Windows failure. Nothing in
    this client reads the cache while writing it, so it is deferred to whichever verb first does.

Added by increment 9:

29. **Should `list`'s stdout become a stated, versioned contract?** It has been "bare names, one per
    line, problems to stderr" since increment 1, but as of this increment a generated completion
    script on a user's machine _parses_ it — and that script may be years older than the CLI it is
    parsing. Nothing marks the format as load-bearing at the point where somebody would change it.
    The cheap answer is a comment plus the test that now pins it; the real answer, if `list` ever
    needs to say more, is a separate machine-shaped verb rather than a change to this one.
30. **Should fish be supported?** It is the _cheapest_ of the three shells to emit — one `complete`
    line per command, native descriptions, and `-a '(cmd)'` re-evaluated at completion time, so the
    dynamic half is a one-liner. It was declined only because neither this machine nor CI could
    execute it, which is a statement about the test rig rather than about fish. Revisit by installing
    fish in CI first and generating second, in that order.
31. **Should the zsh script carry descriptions?** zsh's one real advantage over bash here is showing
    a description beside each candidate, and `_describe` is the one-line way to do it. It was dropped
    so that both generators share one walk and one funnel (`compadd --`), which also removed
    `_describe`'s colon-escaping requirement entirely. `compadd -d` would restore descriptions
    without reintroducing `_describe`; it needs a parallel array and a test harness that reads it.
32. **Should `config set agents --value <TAB>` offer the agent names?** It offers nothing today,
    because `--value` is generic across config keys and the key is a positional argument the flag
    cannot see. Getting it right means keying option values by command path _and_ by the argument
    already typed — real machinery for a CLI that currently has exactly one config key.
33. **A cache directory name containing a newline cannot survive the callback.** The script reads
    `list` line by line, so such a name arrives as two candidates. No line-oriented protocol can do
    better; a NUL-separated one could, and that is a change to `list`, not to the script. Filed here
    because it is the one input class the security tests do _not_ fully handle.
34. **Should the "what is valid here" oracle exist as a verb?** The completion engine answers "given
    the words so far, what may come next", and that is exactly the machine-readable command index the
    agent-CLI literature recommends in place of completion. It exists here only as generated shell.
    Exposing it — as `--json` over the command tree, or a `schema` verb — would give an agent the
    thing completion gives a human, and would make `config`'s declined `schema` subcommand (question 6) a special case of one general answer.

Added by increment 10:

35. **Should a skill or subagent's own name be held to the plugin name rules?** `export` refuses a
    _skillset_ name containing `.` or `_` because the plugin name is verified to want kebab-case,
    with a space a hard error and anything else blocking marketplace sync. A skill inside that
    skillset can carry the same characters and lands at `skills/with_underscore/`, and whether Claude
    minds was never established. Not built because refusing on an unverified rule would break exports
    for no reason, and the rationale for refusing the skillset name is specifically about the plugin
    name, which _is_ verified.
36. **A nori command has no frontmatter, and `claude plugin validate --strict` warns about that.**
    Found by running the validator against a real export: a `commands/*.md` with no frontmatter draws
    `No frontmatter block found`, which fails `--strict`. It is a property of the authored content
    rather than of the export — the project compile copies commands verbatim into
    `.claude/commands/` and has the same shape — and generating a description would put words in the
    author's mouth. Recorded because the export is the first place a vendor tool has an opinion on it.
37. **Should `export` emit a one-plugin `marketplace.json` beside the plugin?** A marketplace can
    live in the same directory as the plugin it lists (`"source": "."`, verified end to end through
    `marketplace add` and `install`), and it is the only route to a persistent install from an
    arbitrary path — `claude plugin install` takes no filesystem path. Declined because the directory
    is already installable two ways without one, and because the spec puts distribution in the org
    repo rather than in a Claude marketplace. Revisit if anyone actually wants to hand a colleague a
    directory rather than a repo.
38. **Plugin agents silently ignore three frontmatter fields, and nothing strips them.** Plugin-shipped
    agents support a restricted subset; `hooks`, `mcpServers` and `permissionMode` are unsupported for
    stated security reasons. Stripping them on export would be tidier, but it needs a YAML frontmatter
    parser, which increment 6 settled this repo does not ship and adds no dependency for. The failure
    mode is a field being ignored rather than content going missing, which is why it was left.
39. **Version is the plugin cache key, and a re-export with an unchanged version is skipped.**
    Verified: `plugin update` on a plugin whose `version` did not change reports "already at the
    latest version" and never refreshes the content, while omitting `version` entirely makes a local
    directory refresh every time. `export` writes `nori.json`'s version, which is the honest
    provenance and the ordinary publish-hygiene bargain — but a user iterating on a skillset and
    re-exporting will meet it, and nothing currently warns.
40. **Should `export` learn other targets?** The extension point is a `--target` flag, which is what
    pandoc, sphinx, openapi-generator and the two closest analogues (rulesync, ruler) all chose over a
    verb per target. Not built, because §6.8 names exactly one format. The rule worth keeping if it is
    ever added is `docker save`/`export`'s: same semantics and a different encoding is a flag, and
    different semantics is a different verb.

---

## Increment 19 — 2026-08-21 — `publish`: resolve, lock, tag (spec §5.2, §9)

The last remaining verb in the spec's verb surface. `publish <unit>` is the synchronous publish
flow: sparse-clone the org repo at `main`, read the unit's `nori.json`, call the registrar to
resolve dependencies, write `nori.lock`, commit + push, then request tag creation.

### Delivered

- **`src/commands/publish.ts`** — `publishUnit({ name }, env?, runner?, fetcher?)` returning
  `PublishResult` (discriminated union). Flow: validate name → resolve credentials (needs repo)
  → mkdtemp → cloneSparse at main → read nori.json from clone → call `resolveForPublish` →
  write `nori.lock` → commitAll → pushBranch("main") → requestTag → cleanup in finally.
  Unlike `submit`, no branch checkout — commits directly on main.
- **`src/core/registrar.ts` additions** — Two new exported functions:
  - `resolveForPublish({ unit, version, dependencies }, env?, fetcher?)` → `POST /api/resolve`
    with the manifest's dependency block; returns `{ resolved: Record<string, { version, sha }> }`.
  - `requestTag({ unit, version }, env?, fetcher?)` → `POST /api/publish/tag`; returns `{ ok }`.
    Both follow the existing Fetcher DI pattern with discriminated union results.
- **Lockfile format (spec §3.2).** `nori.lock` is written as
  `{ lockfileVersion: 1, unit: "skillsets/<name>", version, resolved }` — flattened transitive
  closure from the registrar. Serialized inline in publish.ts; no separate lockfile module needed.
- **Tag format (spec §3.3).** `skillsets/<name>@<version>` — annotated, not lightweight. The CLI
  does not create tags directly; the registrar owns tag creation via its PAT.
- **CLI wiring.** `publish` registered in `run.ts` with `publishOutcome` mapper. stdout is the
  tag string (e.g. `skillsets/my-skillset@1.2.0`), stderr gets `published <name>@<version> as <tag>`.
- **Verb surface.** `"publish"` added to VERBS list in `src/testing/verbs.ts`.
  `publish: ["skillsets"]` added to ARGUMENT_VALUES in `src/commands/completion.ts`.
- **16 tests** covering: success path (return shape, lockfile content, HTTP requests, git sequence,
  commit message, cleanup), no-deps lockfile, and failure modes (INVALID_NAME, NO_REPO, GIT_ERROR
  on clone and push, MANIFEST_NOT_FOUND, RESOLVE_FAILED, TAG_FAILED, cleanup on failure).

### Deliberately not doing

- **Unpublished deps cascade.** Spec §5.2 mentions offering to publish deps that have never
  been published. This is complex UX (prompting, ordering) and deferred.
- **Version bump detection.** The registrar handles tag-exists checks.
- **Separate lockfile module.** The serialization is trivial (one `JSON.stringify` call); a
  separate module would be YAGNI.
- **Branch protection bypass config.** Documented in setup docs, not built into the CLI.

### Open questions

41. **What happens when the v2 registrar's `POST /resolve` endpoint goes live?** The CLI sends the
    right request shape per spec §5.2 (unit path, version, dependencies from manifest). If the
    registrar changes the expected shape, only `resolveForPublish` in `registrar.ts` needs updating.
42. **Should publish validate that the manifest version hasn't already been tagged?** Currently
    deferred to the registrar — `requestTag` returns TAG_FAILED if the registrar refuses. The CLI
    could pre-check by listing existing tags, but that duplicates logic the registrar already owns.

---

## Increment 20 — 2026-08-21 — Dependency materialization during download (spec §5.3)

After downloading a unit from the registrar, the CLI now automatically resolves and materializes
its transitive dependency tree. Dependencies declared in `nori.json` under `dependencies.skills`
and `dependencies.subagents` are downloaded to the cache as top-level entries AND copied into the
parent unit's `skills/` and `subagents/` directories.

### Delivered

- **`src/commands/download.ts` — internal refactor + new logic:**
  - Extracted `downloadToCache()` — the pure download-resolve-extract path without dep handling.
  - `downloadUnit()` now calls `downloadToCache` then `materializeDeps` for the root unit.
  - `materializeDeps()` — BFS traversal of the dependency tree using a single flat queue.
    Each dep is downloaded via `downloadToCache` (not `downloadUnit`, avoiding recursive
    materialization chains) and then `fs.cp`'d into the root's `skills/<name>/` or
    `subagents/<name>/` directory.
  - `readLockfile()` — reads `nori.lock` from the extracted cache entry. If present, locked
    versions override declared floors. This closes the publish→download lockfile loop: `publish`
    writes `nori.lock`, `download` reads it back.
  - `readDependencies()` — reads the `dependencies` field from a cache entry's `nori.json`.
  - Cycle detection via visited `Set<string>` keyed on `kind/name@version`.
  - Best-effort per Principle 7: failed deps are reported in `depProblems`, not thrown.
- **New types:**
  - `DepRecord = { name, version, type }` — a successfully materialized dependency.
  - `DepProblem = { name, message }` — a dependency that failed to resolve/download.
  - `DownloadSuccess` gains optional `deps?: DepRecord[]` and `depProblems?: DepProblem[]`.
- **9 new tests** in `download.test.ts` covering:
  - Direct skill dependency materialization
  - Direct subagent dependency materialization
  - Transitive dependencies (A→B→C)
  - `nori.lock` version pinning (locked version used over floor)
  - Best effort (one dep fails, others succeed)
  - Cycle handling (A→B→A terminates correctly)
  - No-dependencies edge case
  - Skipped download skips dep materialization
  - Cache-hit dep copied without re-download

### Deliberately not doing

- **Parallel dep downloads.** Sequential BFS is simpler and sufficient; deps are typically few.
- **Separate lockfile module.** Read is a single `readJsonFile` call; YAGNI.
- **Version resolution against packument.** Locked or floor version used directly as the spec;
  MVS-style highest-compatible resolution deferred to registrar-side.
- **Dep materialization on `sync`.** `sync` calls `downloadUnit` per unit, so deps are
  materialized transparently without any changes to `sync.ts`.

---

## Increment 21 — 2026-08-21 — Hooks compilation with settings.json key-level merge (spec §6.3, §6.6)

The last unbuilt §6 feature. Skillsets can now carry hooks (agent-side automation triggers), and
the compiler places them into each target agent's configuration. The key innovation is **JSON
key-level merge** — for Claude's `.claude/settings.json`, nori manages specific top-level keys
(like `hooks`) while preserving all user-owned keys (like `permissions`, `model`). This is the
third output primitive alongside owned files and managed text blocks.

### Delivered

- **`src/core/merge.ts` — NEW: JSON key-level merge engine:**
  - `mergeKeys(existing, managed)` — overwrites managed keys, preserves user keys.
  - `hashKeyValue(value)` — stable SHA-256 hash of a JSON value with sorted keys for drift
    detection. Reuses `hashText` from `digest.ts`.
- **`src/core/skillset.ts` — hooks reading:**
  - Added `hooks: Record<string, unknown> | undefined` to the `Skillset` type.
  - `readSkillset()` now reads `hooks.json` from the cache entry root. Malformed files record
    a problem and leave hooks undefined (Principle 7).
- **`src/core/compile.ts` — hooks selection and per-target output:**
  - Hooks selection follows last-wins across the layer stack (same rule as commands).
  - For shared files (Claude's `settings.json`, where `hooksFile === statuslineFile`):
    produces a `DesiredMergeKey` with key `"hooks"`.
  - For standalone hooks files (Codex, Cursor): produces a `DesiredFile` with the hooks JSON.
- **`src/core/output.ts` — merge-key application:**
  - New `DesiredMergeKey` type: `{ path, key, value, layer }`.
  - `ApplyRequest` gains optional `mergeKeys` field.
  - New refusal codes: `MERGEKEY_MODIFIED` (user edited a managed key), `MERGEKEY_UNMANAGED`
    (user has a key nori wants but has no record of writing).
  - `applyMergeKeys()` — reads existing JSON, checks drift per managed key, merges or removes
    keys, writes the result. Mirrors the block pattern: per-key drift, per-key refusal.
- **`src/core/compiled.ts` — manifest extension:**
  - `CompiledFileRecord` gains optional `mergeKey` field as a discriminant alongside `block`.
- **`src/core/drift.ts` — merge-key drift inspection:**
  - `mergeKeyStates()` — checks each claimed merge key against the current file on disk.
  - `inspectCompiled()` routes merge-key records separately from files and blocks.
- **`src/core/adopt.ts` — hooks no longer skipped:**
  - Removed `hooksFile` from the "not something a skillset can carry" loop. Hooks adoption
    itself is a future increment; the message was simply wrong now that hooks compile.
- **`src/testing/skillsets.ts` — test helper:**
  - `SkillsetSpec` gains `hooks` field; `writeSkillset()` writes `hooks.json`.
- **16 new tests** across 4 files:
  - `merge.test.ts` (5): merge-key write, user-key preservation, overwrite, hash determinism,
    hash differentiation.
  - `skillset.test.ts` (3): hooks reading, absent hooks, malformed hooks.
  - `compile.test.ts` (5): merge key for Claude, file for Codex, last-wins, no-hooks, all agents.
  - `output.test.ts` (6): create, preserve user keys, refuse edited key, remove key, manifest
    record, idempotent unchanged.

### Deliberately not doing

- **Hooks adoption.** `init` can now compile hooks into a project, but cannot yet read hooks out
  of a project into a skillset. The `adopt.ts` skip message was removed; the reverse read is a
  future increment.
- **Format translation between agents.** The `hooks.json` content is written as-is for each
  target. If Claude and Cursor have different hook formats, the skillset author is responsible
  for the format. Agent-specific format translation is a future increment.
- **Statusline compilation.** Same pattern (merge key in settings.json), different key. This
  increment proves the mechanism; statusline is the next application of it.
- **MCP compilation.** MCP needs per-agent format translation (JSON for Claude/Cursor, TOML for
  Codex), which is a separate concern.
