# nori-skillsets-v2

Skillsets client v2 — local skillset management and cross-agent compilation. Will replace
nori-skillsets.

The client is useful with no registrar at all. Creating and listing skillsets, choosing which agents
to compile for, compiling a stack of skillsets into a project, adopting the configuration a project
already has, forking a skillset so it can be changed without touching the original, inspecting what
is compiled where, and writing a skillset out as a Claude Code plugin all work offline against local
files.

## Install

Published to npm under the existing package name, with the historical bin aliases:

```bash
npm install -g nori-skillsets
```

`nori-skillsets`, `nori-skillset`, and `sks` all invoke the same CLI. Requires Node 20.10 or newer.

## Commands

| command                | what it does                                                 |
| ---------------------- | ------------------------------------------------------------ |
| `new <name>`           | Create a new skillset in the local cache                     |
| `init <name>`          | Adopt the agent config this folder already has as a skillset |
| `fork <source> <name>` | Copy a skillset in the cache under a new name                |
| `list`                 | List the skillsets in the local cache                        |
| `dir`                  | Print the local cache directory                              |
| `edit [name]`          | Print the directory holding a skillset's source              |
| `config <subcommand>`  | Read and change settings that apply to every project         |
| `switch [names...]`    | Replace this folder's layer stack and compile it             |
| `layer <name>`         | Add a skillset on top of this folder's stack and recompile   |
| `unlayer <name>`       | Remove a skillset from this folder's stack and recompile     |
| `clear`                | Remove the compiled output, keeping the stack that made it   |
| `status`               | Report what is compiled here, and what has changed since     |
| `explain <path>`       | Report which layer owns a path, or holds a block inside it   |
| `export <name> <dir>`  | Write a skillset out as a Claude Code plugin directory       |
| `completion <shell>`   | Print a shell completion script for bash or zsh              |

Run `nori-skillsets --help` for the full interface, or `nori-skillsets <command> --help` for one
command's options. Every command accepts `--json`.

```bash
sks new my-skillset --description "team baseline" --owner jane@corp.com
sks list --json
sks dir
```

### Compiling skillsets into a project

A skillset is stored once, agent-neutral, and compiled into whatever the agents you target actually
read — `CLAUDE.md` or `AGENTS.md`, a skills directory, subagents, slash commands.

```bash
cd ~/code/my-project
sks switch org-baseline            # compile one skillset here
sks layer my-personal              # add another on top; it reads last
sks unlayer my-personal            # take it back off
sks clear                          # remove the compiled output, keep the stack
sks switch                         # put it back
sks clear --purge                  # forget the stack too
```

`switch`, `layer`, and `unlayer` share the same flags:

| flag              | what it does                                                            |
| ----------------- | ----------------------------------------------------------------------- |
| `--project <dir>` | compile into that folder instead of the working directory               |
| `--agent <name>`  | compile for this target only; repeat for several, remembered per folder |
| `--strict`        | fail instead of choosing when two layers want the same skill or command |
| `--json`          | emit the whole outcome as one machine-readable document                 |

`clear` takes `--project`, `--purge`, and `--json`, and deliberately takes neither `--agent` nor
`--strict`: it compiles nothing, so it has no use for either, and a narrowed target list would
rewrite the very record that makes `sks switch` with no name restore what was there.

A `--agent` naming a target this version does not know is refused before anything is compiled,
with the nearest match suggested. Compiling for the empty remainder would delete every file in the
folder and report success, so one typo would be indistinguishable from "compile for no targets".

The layer stack is recorded in the project, at `<project>/.nori/manifest.json`, alongside a record
of every file nori wrote and a digest of what it wrote there. There is no global "active skillset":
copying a directory, adding a worktree, or moving a checkout takes the stack with it.

Later layers win. Skills and subagents are versioned, so the highest version wins wherever it sits
in the stack and the losing requirement is reported and recorded; commands carry no version, so the
last layer wins. Every collision names **both** layers. `--strict` refuses to choose between two
layers you assembled; it stays quiet about nori's own skill losing to a layer that replaces it,
since that is never a decision anyone has to make.

Nori also compiles in one skill of its own, `nori-skillsets`, wherever it is managing a folder. It
tells the agent working in that project what is compiled, how to find the layer that owns a file,
and how to make a change that survives the next compile — by calling this CLI rather than by reading
its state files. It is an ordinary compiled file in every other respect: a skillset that ships a
skill of that name overrides it, `sks clear` removes it, and editing it in place is refused like
anything else. `nori` is reserved as a skillset name because it is the layer that carries it.

Compilation writes files, so it is careful about what it did not write:

- Nori deletes only paths its own manifest says it wrote. A hand-written skill sitting in
  `.claude/skills/` survives every `switch` and every `clear`.
- Shared files like `CLAUDE.md` get one delimited block per layer. Your own lines stay; the blocks
  come and go.
- A file edited since nori wrote it is left alone and reported, not overwritten. A refused path is
  an expected outcome, not an error, so the run still exits `0` — check `refusals` in the `--json`
  output, or read stderr.
- Content a target cannot hold — Codex has no project slash commands, its subagents are TOML — is
  dropped and reported per target, never written somewhere the agent will not look.
- The files nori owns outright are added to your own `.gitignore`, in one delimited block, one
  anchored entry per file and never a directory pattern — git cannot re-include anything under an
  excluded directory, so ignoring `.claude/` would make a skill you wrote by hand permanently
  uncommittable. Files nori only holds a _block_ in, like `CLAUDE.md`, are never listed: that would
  take your own text out of your repository. Outside a git working tree nothing is written and the
  compile says so.

### Seeing what is compiled

```bash
sks status                         # every claimed path, and what has become of it
sks explain .claude/skills/foo/SKILL.md   # which layer put it there
```

Both read the project's own record and change nothing — no recompile, no cache read, so a folder
stays inspectable after the skillsets that produced it are gone. `status` prints one tab-separated
record per line with the path last, and puts the layers, the targets and the per-state summary on
stderr. A path is `unchanged`, `edited`, `missing`, `unreadable`, or — for a delimited block nori
has no record of writing — `unmanaged`, which is what a colleague's fresh clone looks like, since
the project record is not committed while the instruction file is.

Finding drift is the answer, not a failure: both verbs exit `0`. `explain` also reports whether the
path exists at all, separately from who owns it, so "nothing owns this" and "nothing is here" are
distinguishable.

### Adopting a project you already have

```bash
cd ~/code/my-project
sks init my-project-baseline       # its CLAUDE.md, skills, subagents and commands become a skillset
```

`init` reads the instruction file, skills, subagents and commands the folder already has, writes
them into `~/.nori/skillsets/<name>/`, and compiles that skillset straight back into the folder, so
nori owns what was there. Compiling back is not optional: without it every adopted file would sit
where the next `switch` wants to write with nothing recording that nori put it there, and your first
compile would refuse all of it.

Nothing is destroyed on the way. A file is claimed where it lies, only when its contents already
match what would have been written, and it is left exactly as it is. Instruction prose is the one
thing that moves rather than being claimed — the file is emptied and the same run puts the same text
back inside nori's block. The skillset is written and durable before anything is removed, and
anything the compile does not put back is restored as it was, so a compile that refuses your
`CLAUDE.md` cannot leave it empty. A run that does not finish takes its half-made skillset back out
of the cache, so the obvious retry works.

`init` adds itself to the stack rather than replacing it, and what nori already owns is not
adoptable, so running it in a folder nori manages cannot swallow its own output or delete an earlier
layer. It reads only the directories belonging to the targets in force, and takes `--agent` and
`--project` for the same reasons the compile verbs do. Anything it had to leave behind — two agents
holding different copies of one skill, Codex's TOML subagents, a subagent filed in a subdirectory
that has nowhere to go in the flat compiled layout, MCP or hooks files, a template marker in your
prose that compilation would rewrite — is reported rather than silently changed.

### Changing a skillset, including one you did not write

```bash
sks fork org-baseline my-baseline    # copy it under a name of your own
cd "$(sks edit my-baseline)"         # the directory holding that skillset's source
$EDITOR AGENTS.md                    # change it there, where it survives a recompile
sks switch my-baseline --project ~/code/my-project
```

`fork` copies the source's content and nothing that identifies it. The version restarts at `1.0.0`
unless `--version` says otherwise — the copy has published nothing, so inheriting `2.7.3` would make
its first release claim a history that never happened — and `owner` is dropped, since it names who
created a unit and a fork is a new one. Both are reported rather than dropped quietly. Nothing
records where the fork came from: that pointer needs an id that cannot change under it, and a local
copy has none until it comes from a registrar. The source is left exactly as it was, a name already
in the cache is refused rather than merged into, and a source whose `nori.json` cannot be read is
refused too, naming `sks edit <source>` — copying it would leave the source's name inside your copy.

`edit` prints one directory and nothing else, and starts no editor. It is the read half of the pair
that tools like `systemctl` split into `edit` and `cat`, which is what makes `cd "$(sks edit foo)"`
work — a tool that opened an editor here would have nothing to say when it is not on a terminal. With
no name it answers for the last layer compiled into the folder, which is the layer whose content
wins and therefore the one a change belongs in. It is also the one command that still answers for a
skillset whose `nori.json` is missing or damaged, because that is exactly when you need to open it.

Editing a compiled file in the project instead does not survive: the next compile refuses the path
and reports it, which is edit detection working rather than an error.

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
neither Codex nor Cursor has project-level slash commands — so compilation reports per-target gaps
rather than writing files an agent never reads.

A compile verb's `--agent` flag overrides this setting for one folder and is remembered there, so a
later `layer` in the same folder keeps compiling for the same targets without changing anything
machine-wide.

### Shipping a skillset as a Claude Code plugin

`export` writes one skillset out as a plugin directory — a second distribution path, separate from
compiling into a project. Layering does not apply: it is one skillset, not a stack.

```bash
sks export my-skillset ./my-skillset
```

stdout is the directory and nothing else, so it substitutes straight into whatever comes next.
The result is a plugin in the layout Claude Code reads — `.claude-plugin/plugin.json`, with
`skills/`, `agents/`, and `commands/` at the root — and you can install it two ways without a
marketplace:

```bash
claude --plugin-dir ./my-skillset            # this session only
cp -r ./my-skillset ~/.claude/skills/        # every session, as my-skillset@skills-dir
```

`claude plugin validate ./my-skillset --strict` is the vendor's own conformance check if you want a
second opinion.

**`export` never removes anything it did not just create.** It makes the directory you name and
refuses one that already exists, with no `--force` — remove the old one yourself, or export
somewhere free. Every path it writes is inside a directory it made in the same command, and the one
case where it deletes is unwinding that directory if a write fails part-way, so the retry is not
blocked at a path you never chose.

Two things do not survive the trip, and it says so on stderr rather than dropping them quietly:

- **A plugin has nowhere to put an instruction file.** A `CLAUDE.md` at a plugin root is not loaded
  as project context, so your skillset's instructions are shipped as a skill instead — which is what
  Anthropic's documentation prescribes. The cost is real: Claude loads a skill when it judges it
  relevant, where an instruction file is always in context.
- **Path variables resolve to placeholders, not to your machine.** `{{skills_dir}}` becomes
  `${CLAUDE_PLUGIN_ROOT}/skills` because a plugin is meant to be handed to someone else.
  `{{skillsets_dir}}` has no answer at all and is reported.

A skillset whose name contains `.` or `_` cannot be exported: a plugin name takes lowercase letters,
digits and hyphens, and that name is also the prefix an agent sees in `/name:skill`. `export` refuses
rather than renaming behind your back — `fork` it under a hyphenated name and export that.

### Completing commands in your shell

`completion` prints a script and nothing else on stdout, so it is safe to capture or redirect. bash
and zsh are supported.

```bash
nori-skillsets completion bash > ~/.local/share/bash-completion/completions/nori-skillsets
# or, in ~/.bashrc:
eval "$(nori-skillsets completion bash)"
```

```bash
nori-skillsets completion zsh > ~/.zsh/completions/_nori-skillsets   # a directory on your fpath
# or, in ~/.zshrc, in this order:
autoload -Uz compinit && compinit
eval "$(nori-skillsets completion zsh)"
```

The `eval` form registers itself by calling `compdef`, which does not exist until `compinit` has
run — put the two lines the other way round and zsh says `compdef: command not found` and nothing
completes. The `fpath` form has no such requirement: `compinit` finds the file itself.

One script serves `nori-skillsets`, `nori-skillset`, and `sks`, and it asks whichever name you
actually typed, so your own alias works too and so does a build that is not on `PATH`.

**The command list in the script is a snapshot**, taken when you ran the command. The script says so
in its first lines and names the command that replaces it, so regenerate it after upgrading.
Skillset names are not baked in: the script runs `list` while you are pressing Tab, so a skillset
created since works straight away. Nothing a candidate contains is ever handed back to the shell to
expand — a cache directory named `$(…)` is offered as text, not run.

## Designed for agents

The primary consumer of this CLI is a coding agent, so:

- No colors, spinners, animations, or interactive prompts. Every parameter has a flag, and nothing
  hands you off to another program — `sks edit` prints the directory a change belongs in rather than
  opening an editor there, so the answer is the same whether or not anyone is at a terminal.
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
- An expected-but-empty answer is not an error. `list` on an empty cache, `config get` on a key
  nobody has set, `clear` or `unlayer` in a folder nothing was compiled into, `status` in a folder
  nothing was compiled into, `status` that found drift, and a compile that refused to overwrite an
  edited file all exit `0`. The two verbs that can only remove do nothing
  at all in a folder that has never been compiled into, rather than recording an empty stack
  there — that would turn "never compiled" into "an empty stack was chosen" and leave `sks switch`
  with nothing to say.
- A compile prints the paths it wrote on stdout, one per line, and everything it has to say —
  collisions, per-target gaps, refusals — on stderr. `--json` carries all of it at once: the stack,
  the targets, and the `written` / `unchanged` / `removed` / `kept` / `refusals` buckets.
- Every folder nori manages gets the `nori-skillsets` skill compiled into it, so the agent already
  working there can find out what is compiled and change it without being told about this tool
  first. The skill points at the commands, not at `.nori/manifest.json`: the verbs are the contract,
  the file is an implementation detail whose shape will change.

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

What nori compiled into a project lives in that project, at `<project>/.nori/manifest.json`: the
layer stack, the agents it was compiled for, and a digest of every file nori wrote. `NORI_HOME` does
not move it, because it has to travel with the folder. That directory ignores itself — it writes its
own `.gitignore` there, and your own additions to that file are kept.

Your project's own `.gitignore` is the one file nori writes into that you commit, and it gets a
single delimited block naming the compiled files nori owns outright. That block is also the only
record of what nori owned that survives a clone with no `.nori/` in it, which is what stops a
second `sks init` in such a folder from adopting nori's own output.

Every verb refuses a manifest it cannot read rather than replacing it, because it is the record of
what nori is allowed to delete. `sks clear --purge` is the exception and the way out: it discards
`.nori/` and reports that the compiled files the manifest described were left where they are, so
the next compile names each of them as something it did not write.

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
