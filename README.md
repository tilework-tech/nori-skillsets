# nori-skillsets-v2

Skillsets client v2 — local skillset management and cross-agent compilation. Will replace
nori-skillsets.

The client is useful with no registrar at all. `new`, `list`, and `dir` — and, as they land,
`init`, `switch`, `layer`, `clear`, and `config` — all work offline against local files.

## Install

Published to npm under the existing package name, with the historical bin aliases:

```bash
npm install -g nori-skillsets
```

`nori-skillsets`, `nori-skillset`, and `sks` all invoke the same CLI. Requires Node 20.10 or newer.

## Commands

| command      | what it does                             |
| ------------ | ---------------------------------------- |
| `new <name>` | Create a new skillset in the local cache |
| `list`       | List the skillsets in the local cache    |
| `dir`        | Print the local cache directory          |

Run `nori-skillsets --help` for the full interface, or `nori-skillsets <command> --help` for one
command's options. Every command accepts `--json`.

```bash
sks new my-skillset --description "team baseline" --owner jane@corp.com
sks list --json
sks dir
```

## Designed for agents

The primary consumer of this CLI is a coding agent, so:

- No colors, spinners, animations, or interactive prompts. Every parameter has a flag.
- `--json` emits a single machine-readable document on stdout:
  `{"ok":true,"data":{…}}` or `{"ok":false,"error":{"code":…,"message":…}}`.
- stdout carries data only; prose, warnings, and the "learn more" pointer go to stderr. That is
  what keeps `sks list` parseable one-line-per-unit while still being self-describing.
- Exit codes are `0` success, `1` the command failed, `2` bad usage. A failing `--json`
  invocation still emits valid JSON _and_ still exits non-zero.
- Unknown commands and flags report what was not understood, suggest the nearest match, enumerate
  the valid set, and name the source file to go read.

## Where things live

The local cache is `~/.nori/skillsets/<name>/`, holding one directory per unit. A directory is a
unit if and only if it contains a `nori.json`.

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
