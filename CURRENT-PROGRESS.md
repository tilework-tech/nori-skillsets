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
| `init`, `fork`                                              | not started                   |
| `status`, `explain <path>`                                  | not started                   |
| `switch`, `layer`, `unlayer`, `clear`                       | not started                   |
| `config`, `edit`                                            | not started                   |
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

---

## Suggested next increment

The compile pipeline (spec §6), which is both the riskiest work — the spec itself says it is the
part with no prior art to copy — and the part that front-loads the two unverified assumptions in
§12. Natural order: port v1's agent capability table (`agentTable.ts`, which spec §6.6 says is
worth keeping), then the compiled manifest of §3.4 with hash-on-write, then `switch`, then
`layer`/`unlayer`/`clear`.

Before starting it, §12 asks for two things to be verified rather than assumed: what Antigravity
and Grok actually read (start with "does it read `AGENTS.md`"), and whether agents respect the
hierarchical model §6 depends on — flagged unverified since the original spec and still unverified.
