# Noridoc: core

Path: @/src/core

### Overview

- Shared parsing, source resolution, compilation, credential handling, and ownership-aware filesystem operations.
- Compilation consumes agent-neutral source values; source acquisition is separate from output application.

### How it fits into the larger codebase

- [gitSource.ts](gitSource.ts) supplies [skillset.ts](skillset.ts) inputs to [compile.ts](compile.ts). [repository.ts](repository.ts) chooses recorded project identity before the global default.
- [compiled.ts](compiled.ts) persists applied sources and ownership. [output.ts](output.ts) and [drift.ts](drift.ts) share digest and ownership semantics.

### Core Implementation

- Published resolution fetches explicit tag refs from origin or the first remote, selects the highest stable root version with prerelease fallback, then reads tree/blob objects without checkout changes. Local-only repositories read local refs.
- Each root lock must match its identity/version and supported format. Traversal validates dependency floors, pinned manifest identities, release-to-commit mappings, and the full flattened closure. Existing pins do not rerun latest resolution. Visited units terminate dependency cycles.
- Git blob reads are batched. Source path validation rejects unsafe paths and symlinks. Temporary materialization reuses the existing reader; the semantic source directory is reset to the authored unit path before compilation. Unsupported content retains diagnostics.
- Project manifest version 2 records repository, layer modes/releases, saved source inputs, selected unit provenance, and owned paths. Loads are read-only and reject unsupported newer versions before schema validation. Unknown top-level fields survive compatible updates.
- Compiler composition preserves ordered instruction blocks, version selection for skills/subagents, later command precedence, strict conflicts, and target capability diagnostics. The bundled meta-skill has lowest precedence.
- [paths.ts](paths.ts) checks existing ancestors and leaf paths against the physical project root. The writer preflights desired and recorded paths, including whole files, managed blocks, and JSON keys. Paths that escape through symlinks receive `PATH_ESCAPES_PROJECT`; unrelated safe paths can still proceed. Ownership manifest loads and saves also reject state paths that resolve outside the project.
- The writer validates existing ownership before effects, applies whole-file, delimited-block, and shared-JSON-key ownership rules, and saves state last. Removal checks each claimed path and prunes only empty ancestors of removed output.
- [gitCredential.ts](gitCredential.ts) matches exact protocol, host, port, and path before reading the current shared credential store. Clone configures this helper without embedding a token.

### Things to Know

- Source preparation failure leaves project output and recorded selections unchanged. Filesystem application is per-path; a refusal leaves user bytes intact, while other paths can succeed.
- Whole-file edits may be handed back when no longer wanted; shared blocks retain enough ownership to avoid silently deleting edited prose. Malformed/interleaved block regions and unmanaged output are refused.
- Digests normalize CRLF to LF but preserve byte identity otherwise. Block canonicalization removes trailing blank lines consistently so generated blocks do not report false drift.
- Template expansion precedes Markdown parsing; code fences do not escape template markers. Semantic source paths must never contain temporary extraction locations.
- Settings and state use atomic file replacement, not a lock across concurrent invocations. Unreadable state is never reset automatically.
- Legacy cache readers may remain for compatibility tests and internal consumers, but public layering obtains no authoritative source from the machine cache.

Created and maintained by Nori.
