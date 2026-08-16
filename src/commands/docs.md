# Noridoc: commands

Path: @/src/commands

### Overview

- One module per verb or verb family. Each exports plain async functions that take an options object plus `env`, do their filesystem work through [core/](../core/docs.md), and return a result object.
- No module here knows about argv, streams, exit codes, or `--json`. Rendering and exit-code mapping belong to [cli/run.ts](../cli/run.ts); a command's job ends at "what happened."
- These are the verbs with no dependency on the compiler or the network — the local half the spec's build order calls for first — plus `config`, which is the input the compiler will need before it can exist.

### How it fits into the larger codebase

- [cli/run.ts](../cli/run.ts) is the only caller. It registers commander commands (nested, for a family like `config`), translates flags into the options object, and converts the returned result into either prose lines or a JSON document.
- Everything filesystem-shaped goes through `core/`: `skillsetDir`/`skillsetsDir`/`configPath` for location, `validateUnitName` for identity, `parseManifest` and the config schema for shape, `writeJsonAtomic`/`readJsonFile` for content, and `nearestMatches` for did-you-mean on rejected values.
- These modules define the shape of the state later verbs consume. `download`, `switch` and `layer` will read the same `<cache>/<name>/nori.json` tree that `new` writes and `list` scans, and the compiler will read the agent list that `config` writes.
- **The compile verbs have a waiting seam.** `core/output.ts` already applies a desired state to a project and records it in that project's own manifest; `switch`, `layer` and `clear` are the modules that will compute that desired state and call it. `clear` is not a separate mechanism — it is the same call with nothing wanted.
- **Validation of _values_ lives here, not in the schema.** The config schema checks shape; whether a value names a known agent is decided at this boundary, on the way in. That split is what keeps a config naming an unknown agent readable while still stopping a typo from reaching disk.

### Core Implementation

- **`new`** validates the name, resolves the target directory, builds a manifest draft and validates that draft _before_ touching disk. It then refuses to overwrite an existing path, creates the directory, writes `nori.json` atomically, and writes an empty `AGENTS.md` — a skillset whose instruction file does not exist compiles to nothing. Its failure modes are typed (`INVALID_NAME`, `INVALID_MANIFEST`, `ALREADY_EXISTS`) rather than thrown, and become exit code 1: a rejected name is a runtime outcome, not CLI misuse.
- **Optional manifest fields are omitted, never written as null.** Only the flags actually supplied appear in `nori.json`; `version` defaults to `1.0.0` and `type` is fixed to `skillset`.
- **`list`** reads the cache directory (an absent cache is an empty listing, not an error), sorts by name, skips non-directories and dot-directories, and treats a directory as a unit if and only if it contains a `nori.json`. It returns two arrays, `units` and `problems`: an entry that is unopenable, unparseable or schema-invalid becomes a problem naming the unit, and the scan continues. That is spec Principle 7 made concrete — one bad entry must never hide every healthy one.
- **`dir`** is a one-line wrapper over `skillsetsDir`, existing so the printed path and the path `new` writes into cannot drift apart.
- **`config`** exposes read verbs (`get`, `list`) and write verbs (`set`, `add`, `remove`, `unset`) over the machine-wide settings file. Reads return a `ConfigEntry` of `{ key, value, isSet }` plus the load's `problems`; writes return the entry the key now holds, a `changed` flag, and the file's path, so a caller never has to read back to confirm.
- **Every write funnels through one helper** that loads the file once, computes the next value _from what it just loaded_, compares, and skips the write entirely when nothing differs. That is what makes `add` and `remove` idempotent, and it is why the incremental verbs cannot see a value the read did not.
- **Read-modify-write spreads the loaded object** rather than rebuilding one from named fields, so keys written by a newer version of the tool travel through a write untouched.
- **Failures carry a `usage` boolean**, and the CLI layer maps it to an exit code. `true` means the rejected input came from a set that could have been enumerated (unknown key, unrecognised value, `set` with no value); `false` means the command ran and failed (a config file that could not be read). Both kinds also carry a possibly-empty `suggestions` list.

### Things to Know

- **`get` of a known-but-unset key exits 0 and prints the default.** Set-ness is carried in `isSet`, not in the exit code. A non-zero exit for an expected outcome teaches a caller to write `|| true`, which then also swallows the typo case — the one thing it actually needs to notice. An _unknown_ key is a usage error, which is the load-bearing half of the rule.
- **An empty list is a real state, distinct from unset.** Removing the last agent leaves `agents: []` with `isSet: true`, meaning "compile for nothing"; falling back to the default there would silently re-add the agent the user just removed. `unset` is the only way back to the default.
- **`add` and `remove` are no-ops at exit 0 when the value is already in the wanted state**, diverging from git, which errors on both. Check-then-act is a race, and an agent converging declaratively should be able to re-run either without special-casing — the same reasoning as `mkdir -p` and `rm -f`. `add` starts from the effective value, so adding to an unset key extends the default rather than replacing it.
- **`set` replaces the whole list**, preserving the order given and collapsing repeats. It refuses an empty value list and names `unset` in the refusal, so "clear it" cannot be spelled two ways with different meanings.
- **A config file that cannot be understood blocks reads and writes alike**, and the message names the file, because the only way forward is to go and edit it. Nothing is auto-reset.
- **`activeSkillset` is deliberately absent from the settings file.** Which skillsets are active is folder-local and belongs in the compiled manifest at `<project>/.nori/manifest.json`, whose `layers` array already holds it. v1 kept it globally and then needed three separate mechanisms to stop directory-scoped operations mutating global state; `switch` must not reintroduce the key.
- **The directory name is a unit's address**, and it wins over the manifest's own `name` field when the two disagree. A fork renamed on disk but not yet in its manifest is a normal intermediate state, not an error.
- **The cache scan does not recurse.** Recursing would let v1's `personal/`/`public/`/`<org>/` bucket layout be resurrected by accident, and spec §2.1 removed cross-org namespacing.
- **No-clobber is the OS's guarantee, not a check's.** `new` creates the unit with a non-recursive `mkdir` and treats `EEXIST` as "already exists", so two concurrent creations cannot both conclude the name was free, and the case where the name is taken by a _file_ is covered too. It also lets a containment failure from `skillsetDir` throw rather than converting it to a result: any name reaching that call has already passed validation, so a containment failure is a validator bug and should keep its stack.
- Every function defaults `env` to `process.env` but must be _passed_ `io.env` from the CLI layer; forgetting to thread it is what the containment guard in [testing/setup.ts](../testing/setup.ts) catches.

Created and maintained by Nori.
