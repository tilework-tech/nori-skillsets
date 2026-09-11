# Noridoc: nori-skillsets

Path: @/

### Overview

- Compiles agent-neutral skillsets from a selected Git checkout into project agent configuration.
- Editors and ordinary Git own source changes and publication; the CLI owns selection, compilation, adoption, and inspection.

### How it fits into the larger codebase

- [APPLICATION-SPEC.md](APPLICATION-SPEC.md) defines the Git-backed workflow. [README.md](README.md) documents its command interface and migration.
- [src](src/docs.md) separates CLI parsing, command orchestration, and core operations. The companion registrar shares release-tag and dependency-lock conventions and distributes the standalone lock generator.

### Core Implementation

- Global settings and credentials live under `NORI_HOME` (default `~/.nori`). Project repository identity, saved input snapshots, applied releases, and output ownership live in the project `.nori/manifest.json`.
- Published application fetches tags and reads immutable Git objects; explicit local preview reads authored files. Removal uses saved source inputs. Inspection uses only project state and disk.
- The package builds TypeScript to `dist` and ships [assets](assets/docs.md) beside it. Help resolves installed implementation paths.

### Things to Know

- Repository selection is project-local once applied; changing a global default cannot redirect an existing project.
- Source preparation failures precede output writes. The output writer reports per-path refusals and handbacks; it is not a project-wide transaction.
- Legacy caches and v1 content are preserved. State schema upgrades prevent older clients from silently dropping saved source guarantees.

Created and maintained by Nori.
