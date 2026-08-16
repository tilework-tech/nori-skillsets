# Noridoc: core

Path: @/src/core

### Overview

- The bottom layer: where nori keeps things on disk, what a `nori.json` is allowed to say, what a unit may be named, which agents exist and what each of them can actually hold, how files are read and written safely, and — as of the compile work — how compiled output is written into a project without destroying anything the user owns.
- Pure logic with no CLI awareness — no argv, no streams, no exit codes. Every function either returns a value or a result object; only genuinely exceptional conditions throw.
- Imports nothing from `commands/` or `cli/`. This is the invariant that keeps the whole tree testable in-process.

### How it fits into the larger codebase

- [paths.ts](paths.ts) is the single seam for "where does nori keep things," and it now answers for **two** roots: machine state (cache plus settings) resolved from `NORI_HOME`, and per-project compiled state resolved from an explicit project root. The second deliberately takes no `env` — see Things to Know.
- **Two different things are called a manifest, and the docs must not blur them.** [manifest.ts](manifest.ts) is the schema for a unit's _hand-written_ `nori.json` (spec §3.1), validated on the write path by `new` and on the read path by `list`. [compiled.ts](compiled.ts) is the _compiled_ manifest (spec §3.4) that nori writes into a project folder to record what it put there. They share no schema, no location, and no failure posture.
- [output.ts](output.ts) is the only module in the repo that writes compiled output into a user's project. Nothing calls it yet; `switch`, `layer` and `clear` are the next increment and will be its only callers, handing it a fully computed desired state.
- [blocks.ts](blocks.ts) is pure string-to-string and touches no filesystem, so the entire sentinel/splice contract is testable without a temp directory. `output.ts` is its only production consumer.
- [agents.ts](agents.ts) is the capability table the compile pipeline (spec §6) is gated on, and spec §6.6 requires that target list to be an explicit stored choice rather than something inferred from which dot-directories a project happens to have.
- [names.ts](names.ts) governs the identity of a unit, because the name _becomes_ a directory name in the cache. It is the reason the allowlist is stricter than npm's package-name rules.
- [fsutil.ts](fsutil.ts) owns every whole-file write in the repo: `writeTextAtomic` is the primitive and `writeJsonAtomic` is a thin wrapper over it. `output.ts` reads bytes directly (it needs `Buffer`s to hash, not parsed JSON) but never writes except through this module.
- [suggest.ts](suggest.ts) covers the near-miss cases commander cannot see. Commander's built-in did-you-mean handles unknown commands and options; unknown config keys and unknown agent names are _values_, which never reach it.

```
        commands/switch · layer · clear        (next increment; not written yet)
                        │
                        │  applyOutputs({ root, layers, agents, files, blocks })
                        ▼
                  core/output.ts   the only writer into a user's project
                   │      │     │
        ┌──────────┘      │     └────────────┐
        ▼                 ▼                  ▼
   core/blocks.ts   core/compiled.ts    core/fsutil.ts
   pure text:       <project>/.nori/    temp file + rename
   sentinels,       manifest.json       (writeTextAtomic)
   fence scan,      + .gitignore "*"
   region splice
        │                 │                  │
        └─────────────────┴──────────────────┘
                          ▼
                    core/paths.ts   containment + location
```

### Core Implementation

- **Two roots, and only one of them is redirectable.** `noriHome(env)` returns `path.resolve(NORI_HOME)` when set to a non-blank value, else `~/.nori`; `skillsetsDir`, `skillsetDir` and `configPath` all hang off it, so one override isolates all machine state. `compiledStateDir(root)` and `compiledManifestPath(root)` take a **project root** instead and are unaffected by `NORI_HOME`, because that state has to travel with the folder — spec §3.4 chose folder-local storage precisely so `cp -r`, a new worktree, or a moved checkout does not leave a global path table answering for the wrong directory.
- **Containment is re-checked at every join site.** `skillsetDir` independently verifies that a unit name is a single path segment _and_ that the resolved path's parent is exactly the cache root, throwing otherwise; it does not assume the caller validated first, because this is where a traversal would become a real write. `isInsideProject(root, target)` is the same guard for compiled output, and `applyOutputs` runs it on each desired path immediately before acting on that path — per-path, like every other refusal, so an escaping entry is refused without stopping the rest. The predicate is `rel !== "" && rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel)` — a bare `startsWith("..")` rejects a legitimate file named `..foo`, and the `isAbsolute` arm is what catches a Windows drive change, which `path.relative` reports by returning the target unchanged.
- **Three schemas, with three deliberately different stances on unknown keys:**

  | file                                               | authored by | schema                                               | unknown key                                       |
  | -------------------------------------------------- | ----------- | ---------------------------------------------------- | ------------------------------------------------- |
  | `nori.json` ([manifest.ts](manifest.ts))           | a human     | `z.strictObject`                                     | rejected, and zod names it                        |
  | `config.json` ([config.ts](config.ts))             | this tool   | `z.looseObject`                                      | preserved verbatim                                |
  | `.nori/manifest.json` ([compiled.ts](compiled.ts)) | this tool   | `z.looseObject` outside, `z.strictObject` per record | preserved at the top level; a bug inside a record |

  A typo in a hand-written manifest must fail loudly. A top-level key this build has never heard of was probably written by a newer build sharing the same folder or home, so it must survive a read-modify-write. The compiled manifest's file/layer records are machine-written from a fixed shape, so an unexpected key _there_ is a bug rather than a version difference — which is why the strictness is split across one document. The spec's `selected` block (version resolution) is not modelled yet and rides through on the loose top level.

- **Validating things a human typed** is three mechanisms with one posture — reject, and say what to do instead. Both a unit's own `version` and every dependency floor must satisfy `semver.valid(s) === s`, identity comparison being the point (`semver.valid` alone returns a truthy _normalized_ string for `v1.2.0` and `" 1.2.0 "`). `validateUnitName` accumulates one actionable message per distinct problem rather than returning a boolean. `nearestMatches` uses optimal string alignment distance — edit distance plus adjacent transposition — with commander's own thresholds, so a suggestion reads the same wherever in the CLI it was typed.
- **The agent table is a row per target** carrying project-relative locations for the instruction file, skills, subagents plus their on-disk format, commands, MCP, hooks, and statusline. `findAgent` returns `undefined` for a name it does not know, and `unsupportedCapabilities` _derives_ the gap list by asking each slot whether it is `null` — there is no second list to forget to update.

  |          | instruction file | skills           | subagents                   | commands           |
  | -------- | ---------------- | ---------------- | --------------------------- | ------------------ |
  | `claude` | `CLAUDE.md`      | `.claude/skills` | `.claude/agents` (markdown) | `.claude/commands` |
  | `codex`  | `AGENTS.md`      | `.agents/skills` | `.codex/agents` (**TOML**)  | none               |
  | `cursor` | `AGENTS.md`      | `.cursor/skills` | `.cursor/agents` (markdown) | none               |

- **Config load and save.** `loadConfig` maps an absent file to an empty config with no problems (a first run is not a fault), and maps unreadable / unparseable / schema-invalid to a typed failure whose message names the file. A successful load also carries `problems`: human-readable strings for stored values this version does not recognise. `saveConfig` creates the root if needed, reloads and refuses if the current contents cannot be read, then writes through `writeJsonAtomic`.
- **Atomic writes.** `writeTextAtomic` first resolves a symlinked destination to the file it names, then renders to a randomized dot-prefixed temp file **in the same directory** as that file (a cross-filesystem rename fails `EXDEV`), writes with `flush: true` so contents reach disk before the rename, then renames over the target. On any failure it removes the temp file and rethrows against the caller's path, so a failed write leaves neither residue nor a truncated target. Because every individual write is all-or-nothing, a crash part way through a set of files leaves each one entirely old or entirely new — which is what makes a journal unnecessary for the compile pipeline. The parent-directory fsync after the rename is deliberately skipped: Node exposes no direct API, it throws on some platforms, and it only matters across hard power loss. The **async** `writeFile` is load-bearing — the sync one silently drops `flush` when handed a string.
- **Managed blocks are a pure text transform.** `parseBlocks` reads back what a file holds; `spliceBlocks` rewrites nori's region to hold exactly the desired blocks in the order given. Both work on a line array where each line carries its own ending, so copied-through lines keep their original bytes and newly written lines take the file's _dominant_ ending. Sentinels are matched anchored at column zero across the whole line, in one of two styles:

  | style  | used for                 | begin sentinel                               |
  | ------ | ------------------------ | -------------------------------------------- |
  | `html` | `CLAUDE.md`, `AGENTS.md` | `<!-- BEGIN NORI MANAGED BLOCK: <layer> -->` |
  | `hash` | `.gitignore`             | `# BEGIN NORI MANAGED BLOCK: <layer>`        |

  For the markdown style only, a CommonMark six-condition fence scanner masks out lines inside a ` ``` ` or `~~~` block, so a skillset that _documents_ these sentinels does not corrupt the file it is compiled into. The scanner tracks the fence character and run length rather than toggling a boolean, which is what makes tildes and nested-shorter-runs come out right.

- **The region is contiguous and rewritten whole.** It runs from the first opening sentinel to the last closing one and is replaced as a unit, which is what makes spec §6.2's layer ordering hold under insertion, removal and reordering rather than only on first write. With no region and nothing wanted the text comes back untouched; with no region and something wanted the region is appended after one blank line, which removal takes away again so `switch`/`clear`/`switch` does not accumulate blank lines. Anything ambiguous is refused rather than repaired: `BLOCK_MALFORMED` (unpaired, nested, mis-named or duplicated sentinels), `BLOCK_INTERLEAVED` (non-blank user prose between two blocks, which a wholesale rewrite would move), and `BLOCK_BODY_HAS_SENTINEL` (a body carrying a sentinel of its own, checked before anything is scanned).
- **The compiled manifest is loaded before anything is written and saved after everything.** `loadCompiledManifest` returns `status: "ok" | "absent" | "failed"` rather than a boolean `ok`, because a project nobody has compiled into is a normal state and not a failure. It checks the **declared version before the schema** — a manifest from a newer client would usually also fail this version's schema, and reporting that as `MANIFEST_INVALID` sends the reader to delete a file when the remedy is `MANIFEST_TOO_NEW`, upgrade. Load never writes; a file that cannot be understood is left exactly as it is. `saveCompiledManifest` creates `.nori/`, writes a `.gitignore` containing `*` with an **exclusive create** so the user's own additions to it survive, then replaces `manifest.json` atomically.
- **`applyOutputs` is the whole write half, and its ordering is the design.** Load the manifest and abort the entire run if it cannot be read → containment-check every desired path → owned files → shared files, iterated over the **union** of desired block paths and claimed block paths so a file whose last layer went away is still visited → removals, driven only by what the manifest claims → prune the directories those removals emptied → save the manifest last. Called with an empty desired set this **is** `clear`: removal is not a separate code path, so the two cannot come to disagree about what nori considers its own.
- **Every path lands in exactly one outcome**, derived from what the manifest claims crossed with what is on disk:

  | outcome     | meaning                                              | claim afterwards |
  | ----------- | ---------------------------------------------------- | ---------------- |
  | `written`   | content differed, nori wrote it                      | kept             |
  | `unchanged` | disk already matched the desired hash                | kept             |
  | `removed`   | no longer wanted and still nori's, so deleted        | dropped          |
  | `kept`      | no longer wanted but edited, handed back to the user | dropped          |
  | `refusals`  | wanted but not safe to touch                         | kept, if any     |

  Refusals are per-path and never abort the run — `git checkout`'s all-or-nothing posture would let one edited skill block every other layer from updating, and each refusal already leaves the user's bytes in place. Each carries a code naming the reason (the path escapes the project, it exists but nori never wrote it, it was edited since nori wrote it, and so on), with per-block equivalents for the shared-file cases and the block parser's own failures passed straight through.

- **Content is hashed as sha256 over bytes with CRLF collapsed to LF.** Normalising first means a `core.autocrlf` flip or a Windows checkout is not mistaken for an edit; hashing _bytes_ rather than a decoded string means invalid UTF-8 in a damaged file is not laundered through U+FFFD into something that re-encodes as unmodified. sha256 rather than md5 because the protected files _are_ the agent's instructions, which makes this a prompt-injection boundary. Directories are never recorded (pip's `RECORD` precedent); instead the prune walks only the ancestors of paths actually deleted, deepest first, strictly inside the project root, and decides emptiness by classifying `rmdir`'s errno rather than by a `readdir` pre-check that only adds a race window.

### Things to Know

- **`looseObject` only preserves unknown keys if the caller cooperates.** Reading keeps them; writing keeps them only when the caller writes back the object it was handed. Both read-modify-write sites depend on this: `saveConfig` spreads the loaded config, and `applyOutputs` spreads the previous compiled manifest before overwriting the fields it owns. Rebuilding a fresh object from named fields discards everything the schema does not list, and no type error will point that out.
- **The layer name appears in _both_ sentinels, and that is not cosmetic.** Every tool that names only the opening marker shares one latent data-loss bug: with a shared closing marker, rewriting one block spans to the next block's close and deletes it outright (ansible/ansible#47192). HTML comments are the markdown form because Claude Code strips block-level HTML comments before injecting an instruction file, so the sentinels cost no context — the v1 client's `#` form rendered as a level-one heading instead.
- **All marker work happens on a line array, never a multiline regex.** `U+2028` and a lone `\r` are ECMAScript LineTerminators, so `/m`-anchored `^`/`$` treat them as line boundaries while `split(/\r?\n/)` does not — index-based splicing computed from the two desynchronises on any file containing one, and `U+2028` is a routine paste artifact.
- **The fence scanner's correctness depends on the sentinel being column-anchored.** What it deliberately does not model — fences opened inside a list item or a blockquote, and indented code blocks — can only ever hide a sentinel that is itself indented or sharing its line, which the pattern does not match. Loosening that anchoring would reintroduce all of those cases at once.
- **A file can be handed back; a block cannot.** When a refusal happens while nori still wants the path, the claim is kept, so the next run can still say "you edited this" rather than degrading to "something is here"; when the claim is released while the path is no longer wanted, it becomes a `kept` hand-back. Blocks have no hand-back arm, because leaving unclaimed sentinels behind would make nori refuse that file forever — so a drifted block keeps its claim and keeps being reported. Keeping a claim writes back the _whole_ original record, digest and layer together: an entry rebuilt from the digest alone loses `layer` and produces a manifest that fails its own schema on the next read, wedging the folder.
- **Removal is `unlink`, never `fs.rm({ recursive: true })`.** A recorded path that has since become a directory must be refused, not recursively deleted along with whatever the user put inside it. `force: true` suppresses only `ENOENT`, and `fs.rm` reports a directory as `ERR_FS_EISDIR` rather than `EISDIR`, so the narrowest primitive is also the only honest one. Separately, a shared file is deleted when removing nori's blocks leaves it empty — decided from the resulting text rather than from a stored "nori created this" flag, so the manifest cannot disagree with the disk.
- **The manifest is written last, and the loss is chosen rather than avoided.** Manifest-first would leave it claiming digests for content never written, so the next run reports drift the user did not cause; false drift is the worse failure, because spurious prompts are what teach people to reach for a force flag. Manifest-last leaves an orphaned file, which folds into the "something that is not mine is here" refusal that has to exist anyway.
- **Hashing is a text-only rule.** LF normalisation is correct for prose and would be wrong for binary assets, which must hash raw bytes; the writer currently takes `string` contents only, so the question is deferred rather than answered.
- **A file nori cannot understand is never auto-reset or backed up** — not `config.json`, not the compiled manifest. git, gh and aws all refuse to write over a config they cannot parse. For the compiled manifest the consequence is stronger: an unreadable one aborts the whole run before any write, because writing over files it can no longer account for is the one thing the writer must never do. `saveConfig`'s re-read is a last-resort guard reached only by a race, which is why it throws rather than returning a result.
- **There is no lock around read-modify-write anywhere.** Atomic rename prevents a torn file, not a lost update. Concurrent writers may overwrite each other's changes; the file always stays readable.
- **A `null` in the agent table means "this agent has no such concept," never "nobody filled it in."** Codex and Cursor have no project-level custom slash commands, so writing command files for them would be writing files nothing reads — exactly the silent degradation spec §6.6 forbids. Claude is the one target that does not read `AGENTS.md`, which is why the instruction filename is a real per-agent field. Value validation is likewise deliberately absent from the config schema: whether a value names a known agent is checked at the write boundary in [commands/config.ts](../commands/config.ts), so a config written by a newer client stays readable.
- `semver.valid(s) === s` is the whole exact-version rule; a truthiness check silently re-introduces normalization, and semver's `loose` mode accepts things like `= v 2.1.5foo`. `noriHome` intentionally ignores v1's `NORI_GLOBAL_CONFIG` so a stale v1 test environment cannot redirect v2 writes. `readJsonFile` keeps `absent`, `unreadable` and `unparseable` separate because a directory scan needs them separate — only `ENOENT` maps to `absent`, and returning rather than throwing is what stops one root-owned entry from aborting an entire `list`.
- Name validation and near-miss suggestion are hand-rolled rather than pulled from `validate-npm-package-name` and `leven`: the former encodes registry policy (it permits `@scope/name` and says nothing about Windows reserved names) instead of filesystem policy. `UNIT_TYPES`, `AGENT_NAMES` and `CONFIG_KEYS` are the enums their error messages enumerate back to the user; adding an entry changes both validation and the message, and — for agents — is a compile error in the golden-path test until its documented paths are written down.

Created and maintained by Nori.
