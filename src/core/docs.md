# Noridoc: core

Path: @/src/core

### Overview

- The bottom layer: where nori keeps things on disk, what a `nori.json` is allowed to say, what a unit may be named, which agents exist and what each of them can actually hold, and how JSON files are read and written safely.
- Pure logic with no CLI awareness — no argv, no streams, no exit codes. Every function either returns a value or a result object; only genuinely exceptional conditions throw.
- Imports nothing from `commands/` or `cli/`. This is the invariant that keeps the whole tree testable in-process.

### How it fits into the larger codebase

- [paths.ts](paths.ts) is the single seam for "where does nori keep things" — both the skillset cache and the machine-wide settings file resolve from the same `NORI_HOME` root, which is what makes the override total and test isolation possible.
- [manifest.ts](manifest.ts) is the executable form of spec §3.1, used on both the write path (`new` validates the manifest it is about to write) and the read path (`list` validates what it finds), so a manifest this repo writes always parses back through the same schema. [config.ts](config.ts) is its machine-written counterpart and deliberately takes the opposite stance on unknown keys.
- [agents.ts](agents.ts) is the capability table the whole compile pipeline (spec §6) is gated on. Nothing compiles yet; what exists is the answer to "which agents am I compiling for, and what can each one hold," because spec §6.6 requires that answer to be an explicit stored choice rather than something inferred from which dot-directories a project happens to have.
- [names.ts](names.ts) governs the identity of a unit, because the name _becomes_ a directory name in the cache. It is the reason the allowlist is stricter than npm's package-name rules.
- [fsutil.ts](fsutil.ts) is the only place that touches file contents. Its `JsonReadResult` distinction between _absent_ and _unparseable_ is what lets `list` treat "not a unit" and "broken unit" differently, and what lets config refuse to overwrite a file it could not understand.
- [suggest.ts](suggest.ts) covers the near-miss cases commander cannot see. Commander's built-in did-you-mean handles unknown commands and options; unknown config keys and unknown agent names are _values_, which never reach it.

### Core Implementation

- **Cache and config resolution.** `noriHome(env)` returns `path.resolve(NORI_HOME)` when that variable is set to a non-blank value, else `~/.nori`. Resolving is deliberate so a relative override does not follow the working directory around. `skillsetsDir(env)` is `<home>/skillsets`, `skillsetDir(name, env)` is one unit inside it, and `configPath(env)` is `<home>/config.json` — inside the root, unlike v1's `~/.nori-config.json`, which sat outside the directory its own override named.
- **Path containment is re-checked at the join site.** `skillsetDir` independently verifies that the name is a single path segment _and_ that the resolved path's parent is exactly the cache root, throwing otherwise. It does not assume the caller validated the name first, because this is where a traversal would become a real write. Rejected inputs include `..`, `sub/dir`, and absolute paths.
- **Two schemas, opposite failure modes**, and the contrast is intentional:

  | file          | authored by | schema           | unknown key                |
  | ------------- | ----------- | ---------------- | -------------------------- |
  | `nori.json`   | a human     | `z.strictObject` | rejected, and zod names it |
  | `config.json` | this tool   | `z.looseObject`  | preserved verbatim         |

  A typo in a hand-written manifest must fail loudly. A key in the settings file that this build has never heard of was probably written by a newer build, so it must survive: `z.object` would strip it silently on read-modify-write, and `z.strictObject` would refuse to read the file at all.

- **Exact-version gate.** Both a unit's own `version` and every dependency floor must satisfy `semver.valid(s) === s`. Identity comparison is the point: `semver.valid` alone returns a truthy _normalized_ string for `v1.2.0`, `" 1.2.0 "`, and `1.2.3+build`, which would silently rewrite what the author wrote. Ranges like `^1.0.0` are rejected with a message that says so.
- **Name validation returns a list, not a boolean.** `validateUnitName` accumulates one actionable message per distinct problem (length, path separators, uppercase — with the lowercase form suggested — Windows reserved device names, and others) and only falls back to naming the regex when nothing more specific applied.
- **The agent table is a row per target** (`claude`, `codex`, `cursor`) carrying project-relative locations for the instruction file, skills, subagents plus their on-disk format, commands, MCP, hooks, and statusline. `findAgent` returns `undefined` for a name it does not know, and `unsupportedCapabilities` _derives_ the gap list by asking each slot whether it is `null` — there is no second list to forget to update, so the report can never claim support the table provides no location for.

  |          | instruction file | skills           | subagents                   | commands           |
  | -------- | ---------------- | ---------------- | --------------------------- | ------------------ |
  | `claude` | `CLAUDE.md`      | `.claude/skills` | `.claude/agents` (markdown) | `.claude/commands` |
  | `codex`  | `AGENTS.md`      | `.agents/skills` | `.codex/agents` (**TOML**)  | none               |
  | `cursor` | `AGENTS.md`      | `.cursor/skills` | `.cursor/agents` (markdown) | none               |

- **Config load and save.** `loadConfig` maps an absent file to an empty config with no problems (a first run is not a fault), and maps unreadable / unparseable / schema-invalid to a typed failure whose message names the file. A successful load also carries `problems`: human-readable strings for stored values this version does not recognise. `saveConfig` creates the root if needed, reloads and refuses if the current contents cannot be read, then writes through `writeJsonAtomic`.
- **Atomic JSON writes.** `writeJsonAtomic` first resolves a symlinked destination to the file it names, then renders to a randomized dot-prefixed temp file **in the same directory** as that file (a cross-filesystem rename fails `EXDEV`), writes with `flush: true` so contents reach disk before the rename, then renames over the target. On any failure it removes the temp file and rethrows, so a failed write leaves neither residue nor a truncated target. The parent-directory fsync after the rename is deliberately skipped: Node exposes no direct API, it throws `EISDIR`/`EPERM` on some platforms, and it only matters across hard power loss. Following the symlink matters because config is the first file this tool rewrites repeatedly and invites hand-editing, so a dotfile repo linked into place is realistic — renaming over the link would silently detach it and the user would keep editing a file nothing reads.
- **Near-miss suggestions** use optimal string alignment distance — edit distance plus adjacent transposition, because transposition is the typo a keyboard actually produces — with commander's own thresholds (max distance 3, min similarity 0.4) so a suggestion reads the same wherever in the CLI it was typed. Only the candidates tied at the minimum distance are returned, and none at all when nothing is close enough.

### Things to Know

- **`looseObject` only preserves unknown keys if the caller cooperates.** Reading keeps them; writing keeps them only when the caller writes back the object it was handed. Rebuilding a fresh object from named fields discards everything the schema does not list, and no type error will point that out — this is the same trap protobuf hit when proto3 dropped unknown fields.
- **Value validation is deliberately not in the config schema.** The schema checks shape only. Whether a value names an agent this build knows is checked at the write boundary in [commands/config.ts](../commands/config.ts); on the read path an unrecognised value is reported as a problem and still returned, so a config written by a newer client stays usable (spec principle 7, best effort over completeness).
- **A `null` in the agent table means "this agent has no such concept," never "nobody filled it in."** Codex and Cursor have no project-level custom slash commands, so writing command files for them would be writing files nothing reads — exactly the silent degradation spec §6.6 forbids, and exactly what v1 did with Codex prompts. Claude is the one target that does not read `AGENTS.md`, which is why the instruction filename is a real per-agent field.
- **A broken config file is never auto-reset or backed up.** git, gh and aws all refuse to write over a config they cannot parse, and the Node ecosystem converged the same way after auto-reset was found to mask the underlying bug. `saveConfig`'s re-read is the last-resort guard, reached only by a race, which is why it throws rather than returning a result.
- **There is no lock around read-modify-write.** Atomic rename prevents a torn file, not a lost update. Concurrent writers may overwrite each other's changes; the file always stays readable.
- `semver.valid(s) === s` is the whole exact-version rule; changing it to a truthiness check silently re-introduces normalization. Never enable semver's `loose` mode on a hand-written manifest — it accepts things like `= v 2.1.5foo`.
- `noriHome` intentionally ignores v1's `NORI_GLOBAL_CONFIG`. A stale v1 test environment must not be able to redirect v2 writes.
- `readJsonFile` distinguishes three failure kinds because a directory scan needs them separate: `absent` (normal — not a unit), `unreadable` (permissions, or the path is a directory), and `unparseable` (an empty file counts here, not as an empty object). Only `ENOENT` maps to `absent`. Returning rather than throwing on an unreadable file is what stops one root-owned entry from aborting an entire `list`.
- Name validation is hand-rolled rather than delegated to `validate-npm-package-name`, which encodes registry policy (it permits `@scope/name`, treats uppercase as a warning, and says nothing about Windows reserved names) instead of filesystem policy. `suggest.ts` is likewise hand-rolled rather than pulling in `leven`.
- `UNIT_TYPES`, `AGENT_NAMES` and `CONFIG_KEYS` are the enums their error messages enumerate back to the user; adding an entry changes both validation and the message, and — for agents — is a compile error in the golden-path test until its documented paths are written down.

Created and maintained by Nori.
