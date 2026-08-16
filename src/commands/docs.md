# Noridoc: commands

Path: @/src/commands

### Overview

- One module per verb. Each exports a plain async function that takes an options object plus `env`, does its filesystem work through [core/](../core/docs.md), and returns a result object.
- No module here knows about argv, streams, exit codes, or `--json`. Rendering and exit-code mapping belong to [cli/run.ts](../cli/run.ts); a command's job ends at "what happened."
- This increment holds the verbs with no dependency on the compiler or the network — the local half the spec's build order calls for first.

### How it fits into the larger codebase

- [cli/run.ts](../cli/run.ts) is the only caller. It registers one commander subcommand per module, translates flags into the options object, and converts the returned result into either prose lines or a JSON document.
- Everything filesystem-shaped goes through `core/`: `skillsetDir`/`skillsetsDir` for location, `validateUnitName` for identity, `parseManifest` for schema, and `writeJsonAtomic`/`readJsonFile` for content.
- These modules define the shape of the cache that later verbs will consume. `download`, `switch`, and `layer` will read the same `<cache>/<name>/nori.json` tree that `new` writes and `list` scans.

### Core Implementation

- **`new`** validates the name first, resolves the target directory, builds a manifest draft, and validates that draft through `parseManifest` _before_ touching disk. It then refuses to overwrite an existing path, creates the directory, writes `nori.json` atomically, and writes an empty `AGENTS.md`. The instruction file is scaffolded because a skillset whose instruction file does not exist compiles to nothing.
- **`new` failure modes are typed, not thrown**: `INVALID_NAME`, `INVALID_MANIFEST`, `ALREADY_EXISTS`. These become exit code 1 (a command that failed), not exit code 2 (bad usage) — a rejected name is a runtime outcome, not a CLI misuse.
- **Optional manifest fields are omitted, never written as null.** Only the flags actually supplied appear in `nori.json`; `version` defaults to `1.0.0` and `type` is fixed to `skillset`.
- **`list`** reads the cache directory (an absent cache is an empty listing, not an error), sorts entries by name for stable output, skips non-directories and dot-directories, and treats a directory as a unit if and only if it contains a `nori.json`.
- **`list` returns two arrays: `units` and `problems`.** A manifest that is unopenable (permissions, or a path that is not a file), unparseable, or schema-invalid becomes a `problem` naming the unit and explaining what is wrong, and the scan continues. This is spec Principle 7 (best effort over completeness) made concrete: one bad entry must never hide every healthy one, and that includes entries the process cannot read at all.
- **`dir`** is a one-line wrapper over `skillsetsDir`, existing so the printed path and the path `new` writes into cannot drift apart.

### Things to Know

- **The directory name is a unit's address**, and it wins over the manifest's own `name` field when the two disagree. A fork renamed on disk but not yet in its manifest is a normal intermediate state, not an error.
- **The scan does not recurse.** This is deliberate: recursing would let v1's `personal/`/`public/`/`<org>/` bucket layout be resurrected by accident, and spec §2.1 removed cross-org namespacing.
- `new` lets a containment failure from `skillsetDir` throw rather than converting it to a result. Any name reaching that call has already passed `validateUnitName`, so a containment failure would be a validator bug and should keep its stack.
- **No-clobber is the OS's guarantee, not a check's.** `new` creates the unit with a non-recursive `mkdir` and treats `EEXIST` as "already exists", so two concurrent creations cannot both conclude the name was free. A check-then-create would be racy; this is not. It also covers the case where the name is taken by a _file_ rather than a directory.
- Every function defaults `env` to `process.env` but must be _passed_ `io.env` from the CLI layer; forgetting to thread it is what the containment guard in [testing/setup.ts](../testing/setup.ts) catches.

Created and maintained by Nori.
