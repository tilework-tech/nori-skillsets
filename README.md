# nori-skillsets-v2

Skillsets client v2 — local skillset management and cross-agent compilation. Will replace
nori-skillsets.

The client is useful with no registrar at all. `new`, `list`, `dir`, and `config` — and, as they
land, `init`, `switch`, `layer`, and `clear` — all work offline against local files.

## Install

Published to npm under the existing package name, with the historical bin aliases:

```bash
npm install -g nori-skillsets
```

`nori-skillsets`, `nori-skillset`, and `sks` all invoke the same CLI. Requires Node 20.10 or newer.

## Commands

| command               | what it does                                         |
| --------------------- | ---------------------------------------------------- |
| `new <name>`          | Create a new skillset in the local cache             |
| `list`                | List the skillsets in the local cache                |
| `dir`                 | Print the local cache directory                      |
| `config <subcommand>` | Read and change settings that apply to every project |

Run `nori-skillsets --help` for the full interface, or `nori-skillsets <command> --help` for one
command's options. Every command accepts `--json`.

```bash
sks new my-skillset --description "team baseline" --owner jane@corp.com
sks list --json
sks dir
```

### Choosing which agents to compile for

Targets are chosen explicitly and never guessed from which dot-directories a project happens to
have — `.claude/` being present may just be this tool's own earlier output, so detecting it would
mean reading our own tail.

```bash
sks config list                          # agents=claude
sks config add agents --value codex      # claude, codex
sks config get agents                    # one value per line
sks config unset agents                  # back to the default
```

`set` replaces the whole list and needs at least one `--value`; repeat the flag for several. `add`
and `remove` change one value and are safe to re-run — adding a target already in force, or removing
one that is not, succeeds and reports `changed: false` without touching the file. Reading a key
nobody has set succeeds and prints its default; `--json` carries `isSet` so a caller can tell a
default from a choice, and a no-op never turns a default into a choice.

The supported agents are `claude`, `codex`, and `cursor`. They differ in more than directory
names — Claude reads `CLAUDE.md` where the others read `AGENTS.md`, Codex subagents are TOML, and
neither Codex nor Cursor has project-level slash commands — so compilation will report per-target
gaps rather than writing files an agent never reads.

## Designed for agents

The primary consumer of this CLI is a coding agent, so:

- No colors, spinners, animations, or interactive prompts. Every parameter has a flag.
- `--json` emits a single machine-readable document on stdout:
  `{"ok":true,"data":{…}}` or `{"ok":false,"error":{"code":…,"message":…}}`.
- stdout carries data only; prose, warnings, and the "learn more" pointer go to stderr. That is
  what keeps `sks list` parseable one-line-per-unit while still being self-describing.
- Exit codes are `0` success, `1` the command failed, `2` bad usage. The line between the last two
  is whether the tool could have listed the accepted inputs up front: an unknown command, flag,
  config key, or agent name exits `2`, while a free-form name that failed validation, a name
  collision, or an unreadable config file exits `1`. A failing `--json` invocation still emits
  valid JSON _and_ still exits non-zero.
- Unknown commands, flags, config keys, and setting values all report what was not understood,
  suggest the nearest match, enumerate the valid set, and name the source file to go read.
- An expected-but-empty answer is not an error. `list` on an empty cache and `config get` on a key
  nobody has set both exit `0`.

## Where things live

The local cache is `~/.nori/skillsets/<name>/`, holding one directory per unit. A directory is a
unit if and only if it contains a `nori.json`. Settings live beside it at `~/.nori/config.json`.

That file is safe to hand-edit or to symlink in from a dotfiles repository: writes follow the
symlink rather than replacing it, and keys written by a newer version of this tool are preserved
rather than dropped. If it ever becomes unreadable, the tool refuses every write and names the
file instead of resetting it.

Set `NORI_HOME` to relocate the whole nori root — it takes precedence over the default and is
resolved to an absolute path.

```bash
NORI_HOME=/tmp/scratch-nori sks list
```

### Upgrading from v1

v1 kept its cache at `~/.nori/profiles/`, with `personal/`, `public/`, and `<org>/` buckets
inside. v2 reads and writes `~/.nori/skillsets/` and does not use buckets. **v2 does not read,
move, or delete the v1 directory**, so a fresh v2 install starts empty — existing skillsets are
still in `profiles/`, untouched. There is no client-side migration command.

v1's settings lived at `~/.nori-config.json`, outside the root its own override named. v2 keeps
them at `~/.nori/config.json` so `NORI_HOME` isolates settings and cache together. v2 does not read
the v1 file, so agent selection is set once again — `sks config set agents --value …`. Note the
names are now `claude`, `codex`, and `cursor`, where v1 said `claude-code` and `cursor-agent`.

v2 also ignores v1's `NORI_GLOBAL_CONFIG` variable; use `NORI_HOME`.

## Development

```bash
npm install
npm test           # vitest, all in-process, no build required
npm run lint       # types, eslint, prettier
npm run build      # tsc into dist/
```

Tests never touch a real home directory: each one gets a `mkdtemp` root passed via `NORI_HOME`,
and a setup guard fails the run if anything writes to the real `~/.nori`.
