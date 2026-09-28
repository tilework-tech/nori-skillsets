# Noridoc: testing

Path: @/src/testing

### Overview

- Temporary fixture builders and CLI boundary drivers for behavior tests.
- Fixtures isolate project output, nori-skillsets configuration, credentials, and authored Git repositories.

### How it fits into the larger codebase

- [runCli.ts](runCli.ts) drives the real [CLI entry](../cli/run.ts) with captured output. [tmpHome.ts](tmpHome.ts) supplies disposable configuration and project roots.
- [gitRepository.ts](gitRepository.ts) creates real commits and release tags for [source tests](../core/gitSource.test.ts) and [repository workflows](../commands/repository-workflow.test.ts). [skillsets.ts](skillsets.ts) writes skillset folders in the shape [skillset.ts](../core/skillset.ts) reads.

### Core Implementation

- Git fixtures set test identities and disable personal/system Git configuration. Unit writers produce real manifests (with `dependencies.skills` / `dependencies.agents`) and entry files on `main`.
- Release fixtures mirror the registrar: an annotated `<unit>@<version>` tag on a commit whose single parent is `main` and whose tree holds only the unit's folder, optionally with named shared units from `main` copied into the skillset's own `skills/` or `agents/`. No lock files are written.
- Command tests verify generated files, selected releases, offline snapshots, preservation on failure, and ownership outcomes. Clone tests use a local HTTP Git backend to exercise credential-helper behavior.
- [release.test.ts](../commands/release.test.ts) uses a bare repository as the remote and a checkout with `origin` pointing at it. Its conformance test builds a fixed fixture and expects the tree hash the registrar's own test expects. Its side-by-side test runs only when `NORI_REGISTRAR_DIR` names a registrar checkout with a `build/` (run `npm run build` there first): `NORI_REGISTRAR_DIR=/path/to/nori-registrar-v2 npx vitest run src/commands/release.test.ts`. It imports the registrar's built `publishUnit`, `gitObjects` and `forgeCatalog` and compares release trees built from two clones of one remote.
- The CI smoke test in `.github/workflows/ci.yml` builds a slim release the same way with plain Git plumbing and layers it from a `file://` URL without cloning.

### Things to Know

- New tests must avoid personal credentials, production repositories, and real project output. Pass explicit roots and environments.
- Build before packaged-helper tests. A missing executable or unrelated hook failure is not evidence of the intended negative behavior.
- Assert observable output and preservation, not mock call counts or only schema shapes.

Created and maintained by Nori.
