# Noridoc: scripts

Path: @/scripts

### Overview

- Provides the non-npm distribution path for the CLI: a release packager, a tag check used by the release workflow, and a POSIX `sh` installer run by users as `curl -fsSL https://cli.noriskillsets.dev/install.sh | sh`.
- [release.yml](../.github/workflows/release.yml) runs the packager for each `v*` tag, uploads its output to the public installer host `cli.noriskillsets.dev`, and publishes it as an immutable, versioned GitHub release. The workflow file is not yet committed in this repository (the bot that wrote it lacks the `workflows` permission); its content is carried in the pull request description until a maintainer commits it.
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
    reuse the tarball if this tag was already released (host or GitHub)
    assume AWS role (OIDC)            role trusts only refs/tags/v* of this repo
    upload tarball + .sha256 to S3    once; immutable; verified from the host
    gh release create --draft --verify-tag <all assets>   (skipped if published)
    gh release edit --draft=false
    upload install.sh + latest; invalidate   only for a non-prerelease newer than latest
```

```
cli.noriskillsets.dev (Route 53 alias, ACM cert)
  CloudFront ──OAC──> private S3 bucket (versioned, SSE-S3), flat root layout
    /install.sh, /latest                         max-age=300, invalidated each release
    /nori-skillsets-<v>.tgz, .tgz.sha256         1 year, immutable, written once
```

### Core Implementation

- Installer defaults are overridable by environment: `NORI_SKILLSETS_BASE_URL` (release location), `NORI_SKILLSETS_VERSION` (skips reading `latest`), `NORI_SKILLSETS_INSTALL_DIR` (default `~/.nori-skillsets`), and `NORI_SKILLSETS_BIN_DIR` (default `$XDG_BIN_HOME`, else `~/.local/bin`).
- Preconditions run before any download: required tools (including a sha256 tool) must be on `PATH`, and `node --version` must parse to 20.10 or newer. The version must start with a digit, use a safe character set, and contain no `..` before it is used in URLs and paths. Downloads are limited to `https` (and `file`, which the tests use).
- Integrity: the published `.sha256` must be a 64-character hex digest equal to the tarball's sha256 (via `sha256sum` or `shasum -a 256`); otherwise the install aborts with nothing installed.
- Extraction is staged in a hidden temp directory under `<install>/versions/` and moved into `versions/<v>` only after the archive is confirmed to contain the CLI entry point, so a failed or partial install never replaces a working version. An already-present version directory is reused rather than re-extracted, and is checked for the entry point before activation.
- Activation repoints the relative `current` symlink (`ln -sfn`, which briefly removes it rather than renaming atomically) and links the commands through `current`, so upgrades change which version the commands run without touching the bin directory's targets. When the bin directory is not on `PATH`, the installer prints the `export PATH=` line to add; when another command of the same name comes earlier on `PATH` (typically an npm global install), it warns.
- The packager writes the compiled output straight into its staging directory with `--outDir`, leaving the working tree's `dist/` untouched.
- [check-release-tag.sh](check-release-tag.sh) reads the version from [package.json](../package.json) with Node and exits 1, naming the tag and the expected `v<version>`, when they differ (exit 2 on wrong usage). A tag without the `v` prefix is refused, so a release can only publish the version its tag names.
- The workflow creates the release as a draft, uploads every asset the packager wrote (tarball, `.sha256`, `latest`, `install.sh`), then publishes it. The release is therefore never visible half-uploaded, and the flow stays compatible with GitHub immutable releases, where assets cannot change after publishing. It authenticates to GitHub with the job's `GITHUB_TOKEN` (`contents: write`) and to AWS through GitHub OIDC (`id-token: write`), and runs are serialized per tag.
- Host publishing is ordered so the pointer files never name a missing artifact: the versioned tarball and `.sha256` go up before the GitHub release is published, and `latest` and `install.sh` are replaced (and invalidated in CloudFront) only after it is.
- Versioned files are written with a create-only condition (`If-None-Match`). Builds are not byte-reproducible, so when the tag's tarball is already on the host or in its published GitHub release, the workflow releases that file instead of its own build; if the host and GitHub copies differ, or a different tarball already occupies the version, the run fails. Re-running a failed release is therefore safe, and so is backfilling an older tag onto the host.
- `latest` only moves forward: prereleases (a `-` in the version) and versions older than the current `latest` leave it unchanged. All release runs share one concurrency group, so two tags pushed together cannot race it.

### Things to Know

- All installer logic lives in `main`, invoked on the script's last line, so a truncated `curl | sh` download defines functions but runs nothing.
- Old versions under `versions/` are never removed; deleting one would break registrar authentication for clones made by that version.
- The packager must not write to the repository's `dist/` because other tests execute the built credential helper from there concurrently.
- `npm ci` runs with `--ignore-scripts`; the only dependency install scripts (`@firebase/util` optional defaults, `protobufjs` a version notice) are not needed at runtime.
- Temporary download and staging directories are removed by an exit trap on both success and failure.
- This repository is private, so GitHub release asset URLs require authentication. Unauthenticated installs (users, session machines, nori-sessions) download from the installer base URL `cli.noriskillsets.dev`, which the release workflow publishes. It replaced `dev.v2.noriskillsets.dev/cli`, which was served from a single EC2 host without a stable address.
- The AWS role trusts only `v*` tag refs, so a manual `workflow_dispatch` must select the tag itself (not a branch, and not another tag) under "Use workflow from"; the first step fails otherwise.

Created and maintained by Nori.
