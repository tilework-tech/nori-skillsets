# Noridoc: cli

Path: @/src/cli

### Overview

- The process boundary and the commander wiring: argv parsing, flag-to-options translation, help text, exit-code policy, and the prose-versus-JSON rendering split.
- [bin.ts](bin.ts) is the only file in the repo that reads `process.argv`, writes real streams, or sets an exit code. `run(argv, io)` beneath it is pure with respect to `process`.
- Calls down into [commands/](../commands/docs.md) and never the other way around.

### How it fits into the larger codebase

- `bin.ts` is the target of all three published bin aliases (`nori-skillsets`, `nori-skillset`, `sks`). It sets `process.exitCode` rather than calling `process.exit`, which can truncate piped stdout.
- `run(argv, io)` is the seam [testing/runCli.ts](../testing/runCli.ts) drives, so the CLI-surface tests exercise the real parser, the real help text, and the real exit codes in-process rather than spawning a built artifact.
- `io.env` is handed to every command, so the `NORI_HOME` override reaches the filesystem layer without anything reading `process.env` on the way down.
- [sourceLocation.ts](sourceLocation.ts) resolves the install root from `import.meta.url` and derives the file extension from its own module, so pointers say `.ts` when run from source and `.js` when run from `dist`. Help text, unknown-command errors, and command failures that name a source file all use it to name a real, existing file the reader can open.

### Core Implementation

- **`buildProgram(io, collect)` constructs a fresh `Command` per invocation.** Commander's state is mutable and leaks across `parse()` calls, so reusing a program between runs is not safe.
- **The command tree is not flat.** A verb family registers a parent command with children (`config get`, `config set`, …), and every level — root, parent, leaf — declares its own `--json` and its own `Source:` help footer. Everything downstream of parsing therefore has to be depth-aware rather than assuming one level.
- **Commands do not print.** Each action handler calls `collect(outcome)`, where an outcome is either `{ ok: true, lines, data, notes }` or a failure carrying `code`, `message`, and optionally `suggestions`, an overriding `exit` code, and a `source` file to point at. `reportOutcome` renders `lines` to stdout and `notes` to stderr, or serializes `data` into `{"ok":true,"data":…}` — which is what keeps the prose and JSON forms of a command in step by construction.
- **Exit-code mapping has two sources.** Commander's own `CommanderError` codes map through a known usage set to 2 (help and version codes return 0, because commander has _already written_ their output before throwing; anything else is 1, and non-`CommanderError` exceptions are rethrown so real bugs keep their stack). A command's own failure defaults to 1 and overrides to 2 when the command marked the input as one the CLI could have enumerated.
- **The `--json` decision is taken from raw argv** before parsing, so it applies to command failures and to commander's own usage errors alike. After a successful parse it is recomputed by walking the whole command tree for a resolved `json` option, so a `--json` that commander consumed as another flag's value does not silently switch the output format.
- **Commander's stderr is buffered during parse and replayed afterwards.** Commander writes usage errors out _as_ it throws, so the error text and the trailing help are held in a string and emitted only once the JSON-versus-prose choice is known; under `--json`, the buffer is parsed for a suggestion list instead of being printed.
- **Usage errors enumerate the subcommands of the command the arguments actually named**, found by walking argv down the tree until a token is not a known child (or is a flag). Without that walk, a mistake inside a nested family would be answered with the list of _root_ commands, pointing the reader at the wrong interface entirely. A leaf command has no children, so the "available commands" line is omitted rather than printed empty.
- **Bare invocation prints help on stdout and exits 0.** Commander's default for a command with subcommands is help on stderr with exit 1, which an agent reads as a failure. Naming a parent command with no subcommand is a genuine usage error and does exit 2.
- **The "learn more" pointer goes to stderr**, at most once per invocation, on both success and failure, and is suppressed for `--json` and for help/version output — so `sks list` stays parseable one-line-per-unit and machine output stays clean. Bare invocation prints help instead and skips the pointer, since the help it just printed is the same information.

### Things to Know

- **`configureHelp` leaks into subcommands.** Commander's `copyInheritedSettings` hands the root's help configuration to every command created with `.command()`, so a naive `formatHelp` override makes `list --help` print root help. The override branches on `cmd.parent === null` and otherwise delegates to `Help.prototype.formatHelp`, which works because `createHelp()` is `Object.assign(new Help(), configureHelp())`.
- **`enablePositionalOptions()` is required here.** Without it, `new --version 1.2.0` triggers the root's own version flag instead of setting a manifest version. The cost is that options after a verb belong to that verb, which is why **every command at every depth declares its own `--json`** and why the JSON decision is read from raw argv before parsing.
- Help output is pinned to width 80 with colors forced off, so help text does not wrap differently in CI than on a local TTY and commander cannot inject ANSI into machine-read output.
- Structured `suggestions` under `--json` come from two places: commander's buffered "(Did you mean …?)" prose, recovered by regex because `suggestSimilar` is not exported, and a command's own failure result for values commander never sees. Both render identically in prose.
- Root help in [help.ts](help.ts) is hand-written prose (leading with what the tool is _for_, ending with exit codes and the install path), but the **command list inside it is derived** from what is registered — each entry's usage string is built from that command's own declared arguments, with a `<subcommand>` suffix when it has children — so adding a verb needs no edit here. Subcommand help is commander's default formatter plus a `Source:` pointer.
- The root `--version` reads `package.json` at runtime rather than baking the string in, because the release pipeline rewrites that file at publish time — a literal would report the in-repo placeholder forever.

Created and maintained by Nori.
