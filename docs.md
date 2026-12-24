# Noridoc: nori-skillsets

Path: @/

### Overview

- Compiles agent-neutral skillsets from a selected Git repository (a Git URL or a local checkout) into agent configuration for many coding agents. A project folder gets repository-relative locations; the home folder gets each agent's user-level locations, so one compile there applies machine-wide.
- Editors and ordinary Git own source changes; the companion registrar builds releases, and without a registrar the CLI's `release` command builds them in a checkout for the user to push. The CLI owns selection, compilation, adoption, inspection, and registrar-free releases.

### How it fits into the larger codebase

- [README.md](README.md) is the short introduction; [docs/guide.md](docs/guide.md) documents the command interface, and [MIGRATING-FROM-V1.md](MIGRATING-FROM-V1.md) the v1 migration. [assets](assets/docs.md) ships the agent-facing version of the same workflow.
- [src](src/docs.md) separates CLI parsing, command orchestration, and core operations.
- The companion registrar defines the release shape the client reads, and the client's own copy of the build ([release.ts](src/core/release.ts)) must build the same tree for the same inputs: one annotated `<unit-path>@<version>` tag whose commit holds only that unit's folder, with every shared skill and agent in the skillset's dependency closure already copied into it. The client performs no dependency resolution of its own for published releases.

```
registrar / nori-skillsets release  nori-skillsets layer
  main: skillsets/<n>, skills/*,     git ls-remote --tags  -> pick latest skillsets/<n>@*
        agents/*                     git fetch --depth=1   -> temp bare repo
  tag skillsets/<n>@v -> commit      read tree: only skillsets/<n>/ (deps copied inside)
        holding skillsets/<n>/ only  compile -> write project output + .nori/manifest.json
```

### Core Implementation

- Global settings and credentials live under `NORI_HOME` (default `~/.nori`). Project repository identity, saved input snapshots, applied releases, and output ownership live in the project `.nori/manifest.json`.
- Published application lists release tags on the remote and shallow-fetches only the latest tag into a temporary bare repository; `layer` never fetches into or modifies the user's checkout. `release` does fetch into the checkout, but only the remote's `main` into `refs/remotes/<remote>/main` and its release tags into `refs/nori/remote-tags/<remote>/` (never local tags or branches), then creates the release commit and its one new tag in `refs/tags/` without pushing. Explicit local preview (`layer --local`) reads a checkout's working tree and copies shared dependencies from it the way a release would. Removal uses saved source snapshots. Inspection uses only project state and disk.
- The package builds TypeScript to `dist` and ships [assets](assets/docs.md) beside it. Help resolves installed implementation paths, so it works for either install path.
- There are two install paths: npm, and a `curl | sh` installer built by [scripts](scripts/docs.md) that ships a self-contained tarball (compiled `dist`, `assets`, production `node_modules`) and needs only Node. The installer unpacks each version into `~/.nori-skillsets/versions/<version>`, points `current` at it, and links the commands into a bin directory through `current`. Each `v*` tag is published by [release.yml](.github/workflows/release.yml) to the public installer host `cli.noriskillsets.dev` and as a versioned GitHub release; downstream pins (nori-sessions) reference a version and sha256. [npm-publish.yml](.github/workflows/npm-publish.yml) publishes the same CLI to npm as `@noriagentic/skillsets` (`latest` on `v*` tags) and as `nori-skillsets` (`v2` on `v*` tags; never `latest`, which the v1 CLI and its updater still own), and publishes a `X.Y.(Z+1)-next.<run>` snapshot to `next` on both for every push to main.

### Things to Know

- The home scope exists so Nori Sessions can give every harness it supports the same skillsets machine-wide: a stack compiled into `$HOME` is picked up by each agent from its own user-level folder (Claude from `~/.claude`, Antigravity from `~/.gemini/config`, most others from the shared `~/.agents/skills`).
- Repository selection is project-local once applied, though an individual layer can be read from a different repository with `layer --repository`; changing a global default cannot redirect an existing project.
- A Git URL repository is enough to apply releases; editing, `layer --local`, and `init` require a checkout.
- Source preparation failures precede output writes. The output writer reports per-path refusals and handbacks; it is not a project-wide transaction.
- Installed versions are never pruned: `clone --registrar` records the absolute credential-helper path of the version that made the clone in that clone's Git configuration, so removing an old version would break its registrar authentication.
- Legacy caches and v1 content are preserved. State schema upgrades prevent older clients from silently dropping saved source guarantees.

Created and maintained by Nori.
