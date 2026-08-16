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
- [sourceLocation.ts](sourceLocation.ts) resolves the install root from `import.meta.url` and derives the file extension from its own module, so pointers say `.ts` when run from source and `.js` when run from `dist`. Help text and unknown-command errors both use it to name a real, existing file the reader can open.

### Core Implementation

- **`buildProgram(io, collect)` constructs a fresh `Command` per invocation.** Commander's state is mutable and leaks across `parse()` calls, so reusing a program between runs is not safe.
- **Commands do not print.** Each action handler calls `collect(outcome)`, where an outcome is either `{ ok: true, lines, data, notes }` or `{ ok: false, code, message }`. `reportOutcome` then renders `lines` to stdout and `notes` to stderr, or serializes `data` into `{"ok":true,"data":…}` — which is what keeps the prose and JSON forms of a command in step by construction.
- **The `--json` decision is taken from raw argv** before parsing, so it applies to command failures and to commander's own usage errors alike, and works whether written before or after the verb.
- **Commander's stderr is buffered during parse and replayed afterwards.** Commander writes usage errors out _as_ it throws, so the error text and the trailing help are held in a string and emitted only once the JSON-versus-prose choice is known; under `--json`, the buffer is parsed for a suggestion list instead of being printed.
- **Exit-code mapping lives in the `CommanderError` catch.** A known set of usage codes (unknown command/option, missing or excess arguments, invalid argument values) maps to 2; help and version codes return 0 because commander has _already written_ their output before throwing; anything else is 1. Non-`CommanderError` exceptions are rethrown so real bugs keep their stack.
- **Bare invocation prints help on stdout and exits 0.** Commander's default for a command with subcommands is help on stderr with exit 1, which an agent reads as a failure.
- **The "learn more" pointer goes to stderr**, at most once per invocation, on both success and failure, and is suppressed for `--json` and for help/version output — so `sks list` stays parseable one-line-per-unit and machine output stays clean. Bare invocation prints help instead and skips the pointer, since the help it just printed is the same information.

### Things to Know

- **`configureHelp` leaks into subcommands.** Commander's `copyInheritedSettings` hands the root's help configuration to every command created with `.command()`, so a naive `formatHelp` override makes `list --help` print root help. The override branches on `cmd.parent === null` and otherwise delegates to `Help.prototype.formatHelp`, which works because `createHelp()` is `Object.assign(new Help(), configureHelp())`.
- **`enablePositionalOptions()` is required here.** Without it, `new --version 1.2.0` triggers the root's own version flag instead of setting a manifest version. The cost is that options after a verb belong to that verb, which is why **every subcommand declares its own `--json`** and why the JSON decision is read from raw argv rather than from parsed options.
- Help output is pinned to width 80 with colors forced off, so help text does not wrap differently in CI than on a local TTY and commander cannot inject ANSI into machine-read output.
- Structured `suggestions` under `--json` are recovered by regex from commander's buffered "(Did you mean …?)" prose, because `suggestSimilar` is not exported. The prose path needs no Levenshtein dependency — commander's built-in did-you-mean covers unknown commands, aliases, and long options.
- Root help in [help.ts](help.ts) is hand-written prose (leading with what the tool is _for_, ending with exit codes and the install path); subcommand help is commander's default formatter plus a `Source:` pointer. Changing the verb list means editing both `help.ts` and the available-commands list used by the unknown-command error.
- The root `--version` reads `package.json` at runtime rather than baking the string in, because the release pipeline rewrites that file at publish time — a literal would report the in-repo placeholder forever.

Created and maintained by Nori.
