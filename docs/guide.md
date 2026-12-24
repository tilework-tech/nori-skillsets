# nori-skillsets guide

Compile published skillsets from a Git repository into a project's coding-agent configuration.
Use ordinary editors and Git for source changes, collaboration, and releases. A compatible local
repository works without a registrar.

## Install and configure

Requires Git and Node 20.10 or newer. Install without npm:

```sh
curl -fsSL https://cli.noriskillsets.dev/install.sh | sh
```

The installer unpacks each version into `~/.nori-skillsets/versions/<version>` and links the
commands into `~/.local/bin` (or `$XDG_BIN_HOME`), printing the `PATH` line to add when that
directory is not on it. Rerun it to upgrade. Old versions are kept because clones made by
`sks clone --registrar` call the credential helper of the version that made them. Override with
`NORI_SKILLSETS_VERSION`, `NORI_SKILLSETS_INSTALL_DIR`, `NORI_SKILLSETS_BIN_DIR`, or
`NORI_SKILLSETS_BASE_URL`. `npm install -g @noriagentic/skillsets` also works.

```sh
sks config set repository --value https://git.example.com/org/skillsets.git
sks config set agents --value claude --value codex
```

`nori-skillsets`, `nori-skillset`, and `sks` invoke the same program. The `repository` setting
accepts a Git URL or the path of a checkout. With a URL, applying skillsets needs no clone.
Authors who edit skillsets clone the repository with `sks clone <source> <destination>`, which
prints the resulting checkout path. Its destination must not already exist. Clone does not change
repository selections. Failed clones remove only the destination they created.

Each project records one selected repository. Later changes to the global repository default do
not redirect existing projects. Set an explicit project preference with
`sks config set repository --value ~/skillsets --project /path/to/project`.
`config get repository` reads the machine default; `status` reports the applied project's source.
Relative checkout paths are resolved from the command's working directory.

## Commands

| Command                             | Purpose                                                                              |
| ----------------------------------- | ------------------------------------------------------------------------------------ |
| `clone [source] [destination]`      | Clone a whole backing repository; optionally discover a registrar repository.        |
| `release <unit>`                    | Tag a unit's release from the remote's `main` in the checkout; push it with Git.     |
| `migrate-v1`                        | Copy an org's v1 registry (latest versions) into its v2 repository on a branch.      |
| `layer [name[@version]]`            | Add a skillset, pin an exact release, or refresh every selected layer in order.      |
| `unlayer <name>` or `unlayer --all` | Remove selections using saved sources and ownership.                                 |
| `init [name]`                       | Capture existing project agent configuration into the checkout and apply it locally. |
| `status`                            | Inspect applied sources, ownership, and drift offline.                               |
| `config`                            | Configure agents and repository choices, or log in and out.                          |

Run `sks --help` or `sks <command> --help` for arguments and flags. Every command supports
`--json`; `--non-interactive` disables interactive prompts. `config` supports `get`, `list`,
`set`, `unset`, `login`, and `logout`. Repository use does not require a login prompt.

## Apply, preview, and remove

```sh
sks layer team --project /path/to/project
sks layer personal --project /path/to/project
sks layer --project /path/to/project
sks layer --local --project /path/to/project
sks unlayer personal --project /path/to/project
sks unlayer --all --project /path/to/project
```

Ordinary `layer` lists the skillset's release tags with `git ls-remote`, picks the latest, and
fetches only that tag's commit, without history, into a temporary repository. A Git URL is read
directly. A checkout is read through its `origin` remote, or its first remote if `origin` is
absent; a checkout without remotes is read as a local repository. A remote failure is an error.
`layer` never fetches into, checks out, merges, stashes, or resets the editable checkout. Adding an
existing selection neither duplicates it nor changes its position.

`sks layer team@1.2.0` pins that exact release, including a prerelease such as `1.3.0-rc.1`.
Ranges, `latest` and partial versions are refused. Refreshing, or adding another layer, reads a
pinned layer's exact release again instead of the latest; a pinned tag that no longer exists fails
the command and changes nothing. Naming another exact release re-pins the layer in place. To follow
the latest release again, `unlayer` the layer and `layer` it without a version, which adds it back
at the end of the stack. A folder holding a pin records manifest version 5, which older clients
refuse rather than refresh it to the latest release. `--local` cannot read an exact release, so it
fails while a layer from the same repository is pinned.

The latest release is the highest stable semantic version, or the highest prerelease when no
stable release exists. A release already contains every shared skill and agent the skillset
depends on, so nothing else is fetched. The release must hold only `skillsets/<name>/`; any other
content, or a `nori.json` in any of the skillset's `skills/` or `agents/` folders that does not
give that folder's name and type, fails visibly. All requested sources are prepared before project
output changes.

`--local` previews a checkout's working tree, including uncommitted changes, without a fetch or
published-release requirement. It copies the shared skills and agents the skillset depends on from
the working tree, as a release would; a shared unit with the same name as one of the skillset's
own is left out and reported.
It applies only to that invocation. The next ordinary `layer`
returns to published releases. Unsafe paths are rejected; symlinks are skipped, never followed, and
reported along with other unsupported content.

`layer` and `unlayer` support `--project`, repeatable `--agent`, and `--strict`. Agent choices
come from explicit flags, then project state, then machine configuration; directories do not
select agents. The targets are `claude`, `codex`, `cursor`, `gemini`, `copilot`, `goose`,
`opencode`, `kilo`, `cline`, `droid`, `kimi`, and `pi`. Where an agent has no location for some
content (for example no subagent directory, or no instruction file), that content is skipped and
reported as a capability gap. Instruction blocks retain stack order. When two layers ship a skill, subagent, or
command of the same name, the later layer wins; versions are not compared. Conflicts identify the
contributing layers, and `--strict` refuses cross-layer conflicts.

The project saves applied source snapshots, versions, commits where known, source modes, and
ownership in `.nori/manifest.json`. Individual removal compiles the remaining saved inputs without
fetching, upgrading, or rereading edited sources. `unlayer --all` works without the checkout and
forgets the selections. Complete removal uses ownership directly, so unavailable agent definitions
or invalid machine configuration do not block it. Removing an absent selection changes nothing.

### Layers from another repository

`sks layer extra --repository https://git.example.com/other/skillsets.git` reads that new layer
from another repository (a Git URL or a checkout). The choice is recorded on the layer, refreshes
read it from there again, and `status` reports it. The folder's first layer sets the project
repository. Stack order and same-name precedence work as for any other layer.

### Machine-wide (home folder)

When the project folder is your home folder (`$HOME`), every agent compiles to its documented
user-level locations instead of repository-relative ones, so the stack reaches every repository on
the machine:

```sh
sks layer team --project ~
```

Claude gets `~/.claude/CLAUDE.md` and `~/.claude/skills`. Every other agent reads skills from the
shared `~/.agents/skills`, so each skill is written there once. Instructions go to each agent's
user-level file, such as `~/.codex/AGENTS.md`, `~/.gemini/GEMINI.md`, or
`~/.config/opencode/AGENTS.md`; Cursor and Kilo have no user-level instruction file and report an
`instructions` gap. A home folder compiled by an older client into `~/CLAUDE.md` or `~/AGENTS.md`
moves to the user-level locations on the next `layer`.

## Inspect and protect project files

```sh
sks status --project /path/to/project --json
sks status --path .claude/skills/review/SKILL.md --project /path/to/project --json
```

Status reads project state and output only. It does not fetch, compile, or write. Full status
includes ordered layers, repository, modes, applied versions, agent targets, and drift. The path
filter reports existence and file/block owners for that path. Drift is a successful result.

nori-skillsets checks output paths and existing symlink ancestors before writing or removing content. Paths
that escape the project are refused with `PATH_ESCAPES_PROJECT`; unrelated safe paths can still
succeed. Ownership state that resolves outside the project is rejected. Init checks its capture
paths before reading agent configuration.

nori-skillsets removes only recorded owned output. User prose in shared instruction files, unrelated files,
and user-owned JSON keys are preserved. Edited output is refused or kept according to its existing
ownership. Writes have per-path outcomes, not a transaction over the whole project. Check `refusals`
and `kept` in JSON output. Refusals are reported with exit code 0; command failures use 1 and usage
errors use 2. JSON success is `{ok:true,data:...}`; failures are `{ok:false,error:...}`.

The bundled `nori-skillsets` skill is compiled into managed projects and removed with the stack.
Unsupported agent capabilities are reported. Owned whole files receive individual entries in a
managed `.gitignore` block; shared instruction files and whole agent directories are not ignored.

If ownership state is unreadable, removal stops without guessing. Back up the project and
`.nori/manifest.json`, then restore a known-good ownership record if available. For a newer state
version, upgrade the client. If no valid record can be recovered, manually review generated files,
managed blocks, and ignore entries against source or backups. Preserve user edits and prose; do not
solve missing ownership by deleting an entire agent directory. Keep the backup until manual
recovery is complete.

## Author and publish

A repository stores each skillset at `skillsets/<name>/` with a `nori.json` manifest and an
optional `AGENTS.md`. The skills and agents that belong to a skillset live in its own
`skills/<name>/SKILL.md` and `agents/<name>/SUBAGENT.md`, without manifests; it may also have
`commands/` and `hooks.json`. Shared skills and agents live at the repository's top-level
`skills/<name>/` and `agents/<name>/`, each with its own manifest, and have releases of their own.
Preserve supported optional content such as hooks and supporting files.

A skillset manifest identifies its directory: `name`, exact semantic `version`, and
`type: "skillset"`. Declare the shared units it uses, with minimum versions, under
`dependencies.skills` and `dependencies.agents`. See [manifest parsing](../src/core/manifest.ts) and
[source validation](../src/core/gitSource.ts).

A release is one annotated `<unit-path>@<version>` tag on a commit that holds only that unit's
folder. A skillset release also holds a copy of every shared skill and agent in its dependency
closure, taken from their releases. Nothing is written to `main` by a release.

1. Locate the checkout through configuration or status. Use Git branches or worktrees and edit
   authored source there. For a separate named skillset, copy its directory and change the manifest
   name; a branch does not create a new unit name.
2. Run `sks layer team --local --project /path/to/project` to preview changes.
3. Set the new `version` in the manifest, commit, and push to `main`.
4. Release it through the registrar's Publish action, or with `sks release` below. Release shared
   dependencies first if they have no satisfying release.
5. Run ordinary `sks layer` in the project to apply the release.

`sks release <unit-path>` builds a release without a registrar. It works in the checkout the
`repository` setting names:

```sh
sks release skillsets/team
git -C /path/to/checkout push origin refs/tags/skillsets/team@1.2.0
```

It fetches the remote's `main` into `refs/remotes/<remote>/main` and the remote's release tags
into `refs/nori/remote-tags/<remote>/`, then builds the release from the remote's `main`, the
same commit a registrar would read. The fetch writes no tags or branches of yours, so it never
changes or prunes your local tags, even with `fetch.prune` set. Your local `main`, other branches,
and uncommitted work are never released, so push and merge the version change first. A checkout
without a remote is its own repository, and there `release` builds from the checkout's `main`.
The only ref `release` writes in `refs/tags/` is the new release tag, and nothing is pushed.
Dependencies are copied only from releases the remote has: push a dependency's tag before
releasing the skillsets that use it. Running `release` again when the remote's tag already holds
the same content reports that it exists and writes nothing; the same version with other content
is refused, so bump the version. A tag you created but have not pushed is reported with its push
command if it still matches; if it no longer does (for example `main` moved), `release` says so
and suggests deleting it with `git tag -d` or pushing it as it is. A local tag that differs from
the remote's tag of the same name is refused; delete yours.
When a copied shared unit has the same name as one of the skillset's own, the skillset's unit is
kept and a warning names both. `release` refuses a repository whose remote is the logged-in
registrar's Git endpoint, however the URL spells it (with or without a user name, a trailing `/`
or `.git`): publish through the registrar there. It uses the machine's ordinary Git
credentials. See [the command](../src/commands/release.ts) and [the build](../src/core/release.ts).

### Hosting releases without a registrar

Without a registrar, the Git host's tag permissions decide who may create release tags. Use, for
example, GitLab protected tags, a GitHub tag ruleset, or a `pre-receive` hook on a self-hosted
server. Protect `skillsets/**`, `skills/**` and `agents/**`: allow only the people who release to
create these tags, and block updates and deletion. The host must serve the smart Git protocol
over HTTPS or SSH and accept tag pushes. `release` and `layer` use the machine's ordinary Git
credentials. If two people push the same new tag, the second push is refused because the tag
exists. The client also checks the shape of every release it reads.

## Adopt existing configuration

`sks init captured --project /path/to/project` writes captured source to
`skillsets/captured` in the selected checkout (init needs a checkout, not a Git URL), then applies it locally while preserving existing
layers. An existing destination is refused. nori-skillsets' own output is excluded from adoption, conflicting
agent content is reported, and original instruction prose is restored if compilation cannot put it
back. Init creates no commit, tag, or push. If there is nothing to capture, author the repository
files described above. Optional `--assist [engine]` asks an installed agent to help with adoption.

## Registrar authentication

```sh
sks config login --registrar https://skills.example.com --token YOUR_NORI_API_KEY
sks clone --registrar https://skills.example.com ~/skillsets
sks config logout
```

Login also retains email/password and Google SSO options; see `config login --help`. Clone uses
authenticated `GET /api/setup` discovery. For the registrar's own Git endpoint it installs a
repository credential helper, so ordinary Git fetch, pull, and push read the same nori-skillsets credential
store. The helper is restricted to the endpoint's protocol, host, port, and repository path. Tokens
are not stored in remote URLs or Git configuration. Authenticated redirects are refused. GitHub
and other hosts use their ordinary Git/SSH credentials.

Machine settings and separate credentials are under `~/.nori/`, overridable with `NORI_HOME`.
`NORI_REGISTRAR` and `NORI_TOKEN` override stored credentials. Logout removes the stored credential;
an explicitly supplied environment token remains effective until removed from the environment.
Server-side expiry and revocation still apply.

## Legacy migration and development

Existing `~/.nori/skillsets` and v1 profiles are left untouched. To move an organization's v1
registry into its v2 repository, use `migrate-v1`. It reads every skillset, skill and subagent at
its latest v1 version, converts them to this repository layout, and writes one commit onto a
branch. `--dry-run` prints the per-unit plan, `--submit` pushes the branch and opens a pull request,
and `--release` publishes after merge. The operator runbook is
[MIGRATING-FROM-V1.md](../MIGRATING-FROM-V1.md). To move one skillset by hand, copy its authored
content into a checkout. Declare shared dependencies in the manifest rather than committing old
materialized dependency cache copies as skillset members. Preview locally, then release. Existing ownership records remain usable for status and `unlayer --all`;
individual removal needs saved snapshots. New project state uses a version older clients reject.

The installed implementation lives under the install's `dist/` (`Installed at:` in help), with
agent instructions in `assets/meta-skill/SKILL.md`. Help prints resolved source pointers. Repository source
starts at [src/cli/run.ts](../src/cli/run.ts); architecture is documented in [docs.md](../docs.md).

For development, run `npm ci`, `npm run build`, `npm test`, and `npm run lint`. Tests use temporary
Git repositories and projects; build first for tests that execute the packaged credential helper.

To release the CLI, bump `version` in `package.json`, merge, and push the tag `v<version>`.
[The release workflow](../.github/workflows/release.yml) checks that the tag matches the package
version, runs the tests, builds the release with `scripts/package-release.sh <outdir>`, and
publishes `install.sh`, `latest`, `nori-skillsets-<version>.tgz` and its `.sha256` as a GitHub
release. It also uploads them to `https://cli.noriskillsets.dev`, where the installer reads them
without authentication; versioned files are written once, and `latest` and `install.sh` are
replaced after the GitHub release is published. A manual run must select the tag under "Use
workflow from". The tarball carries production `node_modules`, so users need no npm.
