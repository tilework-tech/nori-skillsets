# Noridoc: core

Path: @/src/core

### Overview

- The bottom layer: where the cache lives on disk, what a `nori.json` is allowed to say, what a unit may be named, and how JSON files are read and written safely.
- Pure logic with no CLI awareness — no argv, no streams, no exit codes. Every function either returns a value or a result object; only genuinely exceptional conditions throw.
- Imports nothing from `commands/` or `cli/`. This is the invariant that keeps the whole tree testable in-process.

### How it fits into the larger codebase

- [paths.ts](paths.ts) is the single seam for "where does nori keep things." Every filesystem consumer goes through it, which is what makes the `NORI_HOME` override total and what makes test isolation possible.
- [manifest.ts](manifest.ts) is the executable form of spec §3.1. It is used on both the write path (`new` validates the manifest it is about to write) and the read path (`list` validates what it finds), so a manifest this repo writes always parses back through the same schema.
- [names.ts](names.ts) governs the identity of a unit, because the name _becomes_ a directory name in the cache. It is the reason the allowlist is stricter than npm's package-name rules.
- [fsutil.ts](fsutil.ts) is the only place that touches file contents. Its `JsonReadResult` distinction between _absent_ and _unparseable_ is what lets `list` treat "not a unit" and "broken unit" differently.

### Core Implementation

- **Cache resolution.** `noriHome(env)` returns `path.resolve(NORI_HOME)` when that variable is set to a non-blank value, else `~/.nori`. Resolving is deliberate so a relative override does not follow the working directory around. Blank/whitespace overrides count as unset. `skillsetsDir(env)` is `<home>/skillsets`; `skillsetDir(name, env)` is one unit inside it.
- **Path containment is re-checked at the join site.** `skillsetDir` independently verifies that the name is a single path segment _and_ that the resolved path's parent is exactly the cache root, throwing otherwise. It does not assume the caller validated the name first, because this is where a traversal would become a real write. Rejected inputs include `..`, `sub/dir`, `./foo`, absolute paths, and the empty string.
- **Manifest schema.** `z.strictObject` throughout — including the nested `dependencies` group — so a typo'd key is an error and zod names the offending key. `parseManifest` returns `{ ok: true, value }` or `{ ok: false, message }` where the message is `z.prettifyError` output: every problem at once, each naming the field and echoing the received value.
- **Exact-version gate.** Both a unit's own `version` and every dependency floor must satisfy `semver.valid(s) === s`. Identity comparison is the point: `semver.valid` alone returns a truthy _normalized_ string for `v1.2.0`, `" 1.2.0 "`, and `1.2.3+build`, which would silently rewrite what the author wrote. Ranges like `^1.0.0` are rejected with a message that says so.
- **Name validation returns a list, not a boolean.** `validateUnitName` accumulates one actionable message per distinct problem (length, `.`/`..`, path separators, uppercase — with the lowercase form suggested — trailing dot/space, Windows reserved device names) and only falls back to naming the regex when nothing more specific applied.
- **Atomic JSON writes.** `writeJsonAtomic` renders to a randomized dot-prefixed temp file **in the same directory** as the target (a cross-filesystem rename fails `EXDEV`), writes with `flush: true` so contents reach disk before the rename, then renames over the target. `flush` landed in Node 20.10 and is silently ignored below it, which is why `engines` is `>=20.10.0` rather than `>=20`. On any failure it removes the temp file and rethrows, so a failed write leaves neither residue nor a truncated target.

### Things to Know

- `semver.valid(s) === s` is the whole exact-version rule; changing it to a truthiness check silently re-introduces normalization. Never enable semver's `loose` mode on a hand-written manifest — it accepts things like `= v 2.1.5foo`.
- `noriHome` intentionally ignores v1's `NORI_GLOBAL_CONFIG`. A stale v1 test environment must not be able to redirect v2 writes.
- `readJsonFile` distinguishes three failure kinds because a directory scan needs them separate: `absent` (normal — not a unit), `unreadable` (permissions, or the path is a directory), and `unparseable` (an empty file counts here, not as an empty object). Only `ENOENT` maps to `absent`. Returning rather than throwing on an unreadable file is what stops one root-owned entry from aborting an entire `list`.
- The parent-directory fsync after rename is deliberately skipped: Node exposes no direct API, it throws `EISDIR`/`EPERM` on some platforms, and it only matters across hard power loss.
- Name validation is hand-rolled rather than delegated to `validate-npm-package-name`, which encodes registry policy (it permits `@scope/name`, treats uppercase as a warning, and says nothing about Windows reserved names) instead of filesystem policy.
- `UNIT_TYPES` (`skillset`, `skill`, `subagent`) is the enum the error message enumerates back to the user; adding a type here changes both validation and the message.

Created and maintained by Nori.
