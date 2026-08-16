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
| `switch`, `layer`, `unlayer`, `clear`                       | write half built, unwired     |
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

Added by increment 3:

9. **What does a block's provenance header contain?** Spec §6.2 asks for one. The only description
   anywhere — transcript line 1119, "naming its source skillset and commit" — was written about
   _per-file_ headers, a construct §3.4 replaced with the manifest's `files[].layer`. `spliceBlocks`
   writes the body it is handed and nothing else, so `switch` can add a header without this module
   changing; the decision is deferred to the increment that has a commit sha to put in one.
10. **Should `parseBlocks` refuse interleaved prose the way `spliceBlocks` does?** It does not
    today: interleaving does not stop the blocks being readable, and refusing matters only when
    something is about to be written. But `status` and `explain` will read files through
    `parseBlocks` and will not see a problem the next `switch` will refuse on.
11. **Two layers wanting the same owned path** is undefined here. §6.2's last-wins-and-report is
    `switch`'s job, so `applyOutputs` sees one entry per path by construction — but nothing enforces
    that, and a caller that passed two would get the second silently winning.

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

**`switch`** — the read half of the compile pipeline plus the first verb that drives it. It reads a
skillset from the cache, templates it, merges the layers, and calls `applyOutputs`. `layer`,
`unlayer` and `clear` follow immediately; `clear` is `applyOutputs` with nothing wanted, which
already works.

Three things to settle first, the first two of which increment 3 deliberately left alone:

- **The `~/.nori/skillsets/<name>/` tree** is still undescribed anywhere, and the compiler is the
  first thing that has to read it. That is open question 3 in the list above, and it stops being
  deferrable now.
- **Version selection from a floor** (RESEARCH-NOTES, increment 1) — floor resolution is
  Go-MVS-shaped max-of-minimums, but what to install from that floor is a separate decision with
  three candidate forms and no spec guidance.
- **What goes in a `.gitignore` block, and when.** Spec §6.3 says nori manages one, and increment 3
  built the `hash` comment style that makes it possible, but nothing anywhere says which paths go in
  it, whether it is written on `init` only or on every compile, or what happens outside a git repo.
  The transcript is silent and the user's own position ("whether or not those are gitignored is
  sorta up to the end user") is in unreconciled tension with the spec line.

Two things the writer's shape now forces a decision on, both of which are cheap now and expensive
after `--json` output ships and agents start parsing it:

- **Does a refusal make the command exit non-zero?** `applyOutputs` returns `ok: true` with a
  non-empty `refusals` list. Principle 6 says every degradation is reported; principle 7 says
  best-effort things log and continue. Together those argue for exit 0 with a report on stderr, but
  nothing states it.
- **Are five outcomes the right vocabulary to print?** `kept` and `refusals` are both "nori did not
  touch this", split by whether nori still claims it afterwards. An agent may not need that
  distinction, and merging them later is a breaking change.

`unsupportedCapabilities` exists but still has no consumer. §6.6's per-target gap report is its
first, and `switch` is where it lands — v1's equivalent flags were dead weight for the same reason.
