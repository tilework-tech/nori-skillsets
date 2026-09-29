# Noridoc: scripts

Path: @/scripts

### Overview

- Provides the non-npm distribution path for the CLI: a release packager run by maintainers and a POSIX `sh` installer run by users as `curl -fsSL https://dev.v2.noriskillsets.dev/cli/install.sh | sh`.
- Exists so internal users can install without npm; `npm install -g nori-skillsets` remains the other supported path and ships the same `dist` and [assets](../assets/docs.md).

### How it fits into the larger codebase

```
package-release.sh <outdir>                        install.sh (curl | sh)
  tsc (tsconfig.build.json) -> staging/dist          <base>/latest (unless version pinned)
  + package.json, lock, README, assets               <base>/nori-skillsets-<v>.tgz + .sha256
  + npm ci --omit=dev --ignore-scripts               verify sha256
  tar nori-skillsets-<v>/  ─── publish outdir ───>   <install>/versions/<v>/
  .sha256, latest, copy of install.sh                <install>/current -> versions/<v>
                                                     <bin>/{nori-skillsets,nori-skillset,sks}
                                                        -> <install>/current/dist/cli/bin.js
```

- The packager compiles the same [src](../src/docs.md) tree the npm package builds, using [tsconfig.build.json](../tsconfig.build.json), and bundles production `node_modules` so users need Node but not npm. Every runtime dependency is plain JavaScript, so one tarball serves all platforms.
- The installer links the same command names that [package.json](../package.json) declares as `bin` entries, all pointing at the CLI entry point in [src/cli](../src/cli/docs.md).
- The never-prune rule comes from [gitRemote.ts](../src/core/gitRemote.ts): `clone --registrar` writes an absolute credential-helper path, resolved from the running module's location, into the clone's Git configuration. Node resolves the command symlinks to their real path, so that path names a specific `versions/<v>` directory rather than `current`.
- [install.test.ts](../src/cli/install.test.ts) exercises both scripts end to end against `file://` releases; see [src/cli](../src/cli/docs.md).

### Core Implementation

- Installer defaults are overridable by environment: `NORI_SKILLSETS_BASE_URL` (release location), `NORI_SKILLSETS_VERSION` (skips reading `latest`), `NORI_SKILLSETS_INSTALL_DIR` (default `~/.nori-skillsets`), and `NORI_SKILLSETS_BIN_DIR` (default `$XDG_BIN_HOME`, else `~/.local/bin`).
- Preconditions run before any download: required tools (including a sha256 tool) must be on `PATH`, and `node --version` must parse to 20.10 or newer. The version must start with a digit, use a safe character set, and contain no `..` before it is used in URLs and paths. Downloads are limited to `https` (and `file`, which the tests use).
- Integrity: the published `.sha256` must be a 64-character hex digest equal to the tarball's sha256 (via `sha256sum` or `shasum -a 256`); otherwise the install aborts with nothing installed.
- Extraction is staged in a hidden temp directory under `<install>/versions/` and moved into `versions/<v>` only after the archive is confirmed to contain the CLI entry point, so a failed or partial install never replaces a working version. An already-present version directory is reused rather than re-extracted, and is checked for the entry point before activation.
- Activation repoints the relative `current` symlink (`ln -sfn`, which briefly removes it rather than renaming atomically) and links the commands through `current`, so upgrades change which version the commands run without touching the bin directory's targets. When the bin directory is not on `PATH`, the installer prints the `export PATH=` line to add; when another command of the same name comes earlier on `PATH` (typically an npm global install), it warns.
- The packager writes the compiled output straight into its staging directory with `--outDir`, leaving the working tree's `dist/` untouched.

### Things to Know

- All installer logic lives in `main`, invoked on the script's last line, so a truncated `curl | sh` download defines functions but runs nothing.
- Old versions under `versions/` are never removed; deleting one would break registrar authentication for clones made by that version.
- The packager must not write to the repository's `dist/` because other tests execute the built credential helper from there concurrently.
- `npm ci` runs with `--ignore-scripts`; the only dependency install scripts (`@firebase/util` optional defaults, `protobufjs` a version notice) are not needed at runtime.
- Temporary download and staging directories are removed by an exit trap on both success and failure.

Created and maintained by Nori.
