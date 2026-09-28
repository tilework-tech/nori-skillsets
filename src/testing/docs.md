# Noridoc: testing

Path: @/src/testing

### Overview

- Temporary fixture builders and CLI boundary drivers for behavior tests.
- Fixtures isolate project output, nori-skillsets configuration, credentials, and authored Git repositories.

### How it fits into the larger codebase

- [runCli.ts](runCli.ts) drives the real [CLI entry](../cli/run.ts) with captured output. [tmpHome.ts](tmpHome.ts) supplies disposable configuration and project roots. [verbs.ts](verbs.ts) is the list of public verbs the CLI tests expect to be registered.
- [gitRepository.ts](gitRepository.ts) creates real commits and release tags for [source tests](../core/gitSource.test.ts) and [repository workflows](../commands/repository-workflow.test.ts). [skillsets.ts](skillsets.ts) writes skillset folders in the shape [skillset.ts](../core/skillset.ts) reads.

### Core Implementation

- Git fixtures set test identities and disable personal/system Git configuration. Unit writers produce real manifests (with `dependencies.skills` / `dependencies.agents`) and entry files on `main`.
- Release fixtures (`tagRelease`, `releaseGitUnit` in [gitRepository.ts](gitRepository.ts)) produce the release shape readers expect, built by hand with plain Git plumbing: an annotated `<unit>@<version>` tag (message: the tag name) on a commit whose single parent is the fixture's current `HEAD` (its `main`) and whose tree holds only the unit's folder. Named shared units in `copies` are copied into the skillset's own `skills/` or `agents/` from `HEAD`, not from their own releases, and there is no closure resolution, floor check or `Nori-Author:` trailer. They serve reader tests (source, clone, CLI and repository-workflow tests); they are not the real build and are not used to test it. No lock files are written.
- Command tests verify generated files, selected releases, offline snapshots, preservation on failure, and ownership outcomes. Clone tests use a local HTTP Git backend to exercise credential-helper behavior.
- [release.test.ts](../commands/release.test.ts) tests the real build through the CLI instead of the fixtures. It uses a bare repository as the remote and a checkout with `origin` pointing at it; a helper commits and pushes to `main` to stand in for a merged change, and tests push tags explicitly because `release` never does. Its conformance test builds a fixed fixture (including an executable script, a name clash and a prerelease, and a shared unit changed on `main` after its release) and expects the SHA-1 tree hash the registrar's own test expects. Its side-by-side test runs only when `NORI_REGISTRAR_DIR` names a built registrar checkout (run `npm run build` there first so `build/server` exists): `NORI_REGISTRAR_DIR=/path/to/nori-registrar-v2 npx vitest run src/commands/release.test.ts`. It imports the registrar's built `publishUnit`, `gitObjects` and `forgeCatalog`, runs them in a second clone of the same remote, and compares each release tree with the one `release` built in the checkout.
- The CI smoke test in `.github/workflows/ci.yml` builds a slim release the same way with plain Git plumbing and layers it from a `file://` URL without cloning.

### Things to Know

- [setup.ts](setup.ts) fails the run if the real `~/.nori` changed, but it snapshots only what nori-skillsets writes there (the `skillsets/` tree and whether the config and credentials files exist, with locations taken from [paths.ts](../core/paths.ts)), because other tools such as the Nori CLI write under the same directory during a run.
- The conformance fixture holds no symlink: `release` refuses content `layer` cannot read, so the fixture is limited to content both the build and the reader accept. The registrar's copy of the fixture must stay identical for the shared tree hash to match.
- New tests must avoid personal credentials, production repositories, and real project output. Pass explicit roots and environments.
- Build before packaged-helper tests. A missing executable or unrelated hook failure is not evidence of the intended negative behavior.
- Assert observable output and preservation, not mock call counts or only schema shapes.

Created and maintained by Nori.
