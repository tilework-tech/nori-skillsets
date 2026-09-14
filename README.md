# nori-skillsets

Compile published skillsets from a Git repository into a project's coding-agent configuration.
Use ordinary editors and Git for source changes, collaboration, and releases. A compatible local
repository works without a registrar.

## Install and configure

Requires Git and Node 20.10 or newer.

```sh
npm install -g nori-skillsets
sks clone /path/to/source-repository ~/skillsets
sks config set repository --value ~/skillsets
sks config set agents --value claude --value codex
```

`nori-skillsets`, `nori-skillset`, and `sks` invoke the same program. Clone accepts a Git URL
or local path and prints the resulting checkout path. Its destination must not already exist.
It does not change repository selections. Failed clones remove only the destination they created.

Each project records one selected checkout as an absolute path. Later changes to the global
repository default do not redirect existing projects. Set an explicit project preference with
`sks config set repository --value ~/skillsets --project /path/to/project`.
`config get repository` reads the machine default; `status` reports the applied project's source.
Relative paths are resolved from the command's working directory.

## Commands

| Command                             | Purpose                                                                              |
| ----------------------------------- | ------------------------------------------------------------------------------------ |
| `clone [source] [destination]`      | Clone a whole backing repository; optionally discover a registrar repository.        |
| `layer [name]`                      | Add a skillset or refresh every selected layer in order.                             |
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

Ordinary `layer` fetches release tags from `origin`, or the first available remote if `origin`
is absent. A repository without remotes uses its local tags. A configured remote failure is an
error. The operation reads Git objects without checking out, merging, stashing, or resetting the
editable checkout. Adding an existing selection neither duplicates it nor changes its position.

A root release is the highest stable semantic version, or the highest prerelease when no stable
release exists. A malformed selected release fails visibly. Each root's `nori.lock` pins the
complete dependency closure to exact versions and commits; a newer dependency release does not
upgrade those pins. All requested sources are prepared before project output changes.

`--local` previews authored root and dependency files, including uncommitted changes, without a
fetch or published-release requirement. It applies only to that invocation. The next ordinary
`layer` returns to published releases. Source symlinks and unsafe paths are rejected; unsupported
content is reported.

`layer` and `unlayer` support `--project`, repeatable `--agent`, and `--strict`. Agent choices
come from explicit flags, then project state, then machine configuration; directories do not
select agents. Instruction blocks retain stack order. Skills and subagents use highest-version
composition; commands use the later layer. Conflicts identify the contributing layers, and
`--strict` refuses cross-layer conflicts.

The project saves applied source snapshots, versions, commits where known, source modes, and
ownership in `.nori/manifest.json`. Individual removal compiles the remaining saved inputs without
fetching, upgrading, or rereading edited sources. `unlayer --all` works without the checkout and
forgets the selections. Complete removal uses ownership directly, so unavailable agent definitions
or invalid machine configuration do not block it. Removing an absent selection changes nothing.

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

A repository stores `skillsets/<name>/nori.json`, `nori.lock`, and `AGENTS.md`. A skillset may also
contain `inlined-skills/<name>/`, `inlined-subagents/<name>/`, and `commands/`. Referenced units
are siblings at `skills/<name>/` and `subagents/<name>/`, with their own manifests and `SKILL.md`
or `SUBAGENT.md` entry files. Preserve supported optional content such as hooks and supporting files.

A new skillset manifest identifies its directory: `name`, exact semantic `version`, and
`type: "skillset"`. Declare dependency minimum versions under `dependencies.skills` and
`dependencies.subagents`. A dependency-free release still requires a lock with an empty closure.
See [manifest parsing](src/core/manifest.ts) and [source validation](src/core/gitSource.ts).

1. Locate the checkout through configuration or status. Use Git branches or worktrees and edit
   authored source there. For a separate named skillset, copy its directory and change the manifest
   name; a branch does not create a new unit name.
2. Run `sks layer team --local --project /path/to/project` to preview changes.
3. Fetch release tags and generate a lock with the registrar package's standalone `nori-lock`
   utility. Publish prerequisite dependencies first if they have no satisfying release.
4. Commit source and lock, create `<unit-path>@<exact-version>`, then push with Git.
5. Run ordinary `sks layer` in the project to apply the release.

The utility is distributed by the companion `nori-registrar-v2` package, requires Node 22.16+
and Git, and does not require a running registrar. Install a build containing the utility with
`npm install -g /path/to/nori-registrar-v2` after running `npm ci` and `npm run build` in that
repository. Its source is `server/bin/lock.ts`; its installed entry is
`node_modules/nori-registrar-v2/build/server/bin/lock.js`. An npm-distributed build can be installed
with `npm install -g nori-registrar-v2`.

From the backing checkout, after setting the root manifest version to `1.2.0`:

```sh
git fetch origin 'refs/tags/*:refs/tags/*'
nori-lock --repository . --unit skillsets/team
git add skillsets/team
git commit -m 'Release team 1.2.0'
git tag skillsets/team@1.2.0
git push --atomic origin HEAD refs/tags/skillsets/team@1.2.0
```

For a local-only repository omit fetch and push. Lock generation reads published local refs and
writes only the root `nori.lock`; it does not commit, tag, push, or invent dependency releases.
Resolution errors leave an existing lock unchanged. Registrar Git hooks validate new releases and
reject replacing or deleting release tags. Other hosts may have different policies, so the client
also validates every selected release.

## Adopt existing configuration

`sks init captured --project /path/to/project` writes captured source to
`skillsets/captured` in the selected checkout, then applies it locally while preserving existing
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

Existing `~/.nori/skillsets` and v1 profiles are left untouched. Copy authored content into the
selected checkout explicitly. Reconstruct dependency declarations and locks rather than committing
old materialized `skills/` or `subagents/` cache copies as authored inline units. Preview locally,
then publish with Git. Existing ownership records remain usable for status and `unlayer --all`;
individual removal needs saved snapshots. New project state uses a version older clients reject.

The installed implementation lives under `node_modules/nori-skillsets/dist/`, with agent
instructions in `assets/meta-skill/SKILL.md`. Help prints resolved source pointers. Repository source
starts at [src/cli/run.ts](src/cli/run.ts); architecture is documented in [docs.md](docs.md).

For development, run `npm ci`, `npm run build`, `npm test`, and `npm run lint`. Tests use temporary
Git repositories and projects; build first for tests that execute the packaged credential helper.
