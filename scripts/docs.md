# Noridoc: scripts

Path: @/scripts

### Overview

- Provides the non-npm distribution path for the CLI: a release packager, a tag check used by the release workflow, and a POSIX `sh` installer run by users as `curl -fsSL https://dev.v2.noriskillsets.dev/cli/install.sh | sh`.
- [release.yml](../.github/workflows/release.yml) runs the packager for each `v*` tag and publishes its output as an immutable, versioned GitHub release.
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
- [install.test.ts](../src/cli/install.test.ts) exercises the packager and installer end to end against `file://` releases, and [release-tag.test.ts](../src/cli/release-tag.test.ts) covers the tag check; see [src/cli](../src/cli/docs.md).
- Downstream consumers pin a specific release rather than following `latest`: nori-sessions keeps the CLI version and tarball sha256 in its own repository (`broker/server/bootstrap/skillsets-v2-cli.lock.json`), so the expected digest no longer comes from the same origin as the tarball. Versioned GitHub releases give that pin an immutable artifact to be derived from.

```
bump package.json version -> merge -> push tag vX.Y.Z
  release.yml (tag push, or workflow_dispatch with an existing tag)
    checkout the tag
    check-release-tag.sh "$TAG"      tag must equal "v" + package.json version
    npm ci --ignore-scripts; npm test
    package-release.sh $RUNNER_TEMP/release; sha256sum -c
    gh release create --draft --verify-tag <all assets>
    gh release edit --draft=false
```

### Core Implementation

- Installer defaults are overridable by environment: `NORI_SKILLSETS_BASE_URL` (release location), `NORI_SKILLSETS_VERSION` (skips reading `latest`), `NORI_SKILLSETS_INSTALL_DIR` (default `~/.nori-skillsets`), and `NORI_SKILLSETS_BIN_DIR` (default `$XDG_BIN_HOME`, else `~/.local/bin`).
- Preconditions run before any download: required tools (including a sha256 tool) must be on `PATH`, and `node --version` must parse to 20.10 or newer. The version must start with a digit, use a safe character set, and contain no `..` before it is used in URLs and paths. Downloads are limited to `https` (and `file`, which the tests use).
- Integrity: the published `.sha256` must be a 64-character hex digest equal to the tarball's sha256 (via `sha256sum` or `shasum -a 256`); otherwise the install aborts with nothing installed.
- Extraction is staged in a hidden temp directory under `<install>/versions/` and moved into `versions/<v>` only after the archive is confirmed to contain the CLI entry point, so a failed or partial install never replaces a working version. An already-present version directory is reused rather than re-extracted, and is checked for the entry point before activation.
- Activation repoints the relative `current` symlink (`ln -sfn`, which briefly removes it rather than renaming atomically) and links the commands through `current`, so upgrades change which version the commands run without touching the bin directory's targets. When the bin directory is not on `PATH`, the installer prints the `export PATH=` line to add; when another command of the same name comes earlier on `PATH` (typically an npm global install), it warns.
- The packager writes the compiled output straight into its staging directory with `--outDir`, leaving the working tree's `dist/` untouched.
- [check-release-tag.sh](check-release-tag.sh) reads the version from [package.json](../package.json) with Node and exits 1, naming the tag and the expected `v<version>`, when they differ (exit 2 on wrong usage). A tag without the `v` prefix is refused, so a release can only publish the version its tag names.
- The workflow creates the release as a draft, uploads every asset the packager wrote (tarball, `.sha256`, `latest`, `install.sh`), then publishes it. The release is therefore never visible half-uploaded, and the flow stays compatible with GitHub immutable releases, where assets cannot change after publishing. It authenticates with the job's `GITHUB_TOKEN` (`contents: write`), and runs are serialized per tag.

### Things to Know

- All installer logic lives in `main`, invoked on the script's last line, so a truncated `curl | sh` download defines functions but runs nothing.
- Old versions under `versions/` are never removed; deleting one would break registrar authentication for clones made by that version.
- The packager must not write to the repository's `dist/` because other tests execute the built credential helper from there concurrently.
- `npm ci` runs with `--ignore-scripts`; the only dependency install scripts (`@firebase/util` optional defaults, `protobufjs` a version notice) are not needed at runtime.
- Temporary download and staging directories are removed by an exit trap on both success and failure.
- This repository is private, so GitHub release asset URLs require authentication. Session machines and nori-sessions' unauthenticated fetches still download from the installer base URL (`dev.v2.noriskillsets.dev`), which is published separately: copying a release's assets there is a manual step the workflow does not perform.

Created and maintained by Nori.
