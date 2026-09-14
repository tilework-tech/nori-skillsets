# Noridoc: testing

Path: @/src/testing

### Overview

- Temporary fixture builders and CLI boundary drivers for behavior tests.
- Fixtures isolate project output, nori-skillsets configuration, credentials, and authored Git repositories.

### How it fits into the larger codebase

- [runCli.ts](runCli.ts) drives the real [CLI entry](../cli/run.ts) with captured output. [tmpHome.ts](tmpHome.ts) supplies disposable configuration and project roots.
- [gitRepository.ts](gitRepository.ts) creates real commits and release tags for [source tests](../core/gitSource.test.ts) and [repository workflows](../commands/repository-workflow.test.ts).

### Core Implementation

- Git fixtures set test identities and disable personal/system Git configuration. Release fixtures write actual manifests, content, and locks.
- Command tests verify generated files, selected releases, offline snapshots, preservation on failure, and ownership outcomes. Clone tests use a local HTTP Git backend to exercise credential-helper behavior.

### Things to Know

- New tests must avoid personal credentials, production repositories, and real project output. Pass explicit roots and environments.
- Build before packaged-helper tests. A missing executable or unrelated hook failure is not evidence of the intended negative behavior.
- Assert observable output and preservation, not mock call counts or only schema shapes.

Created and maintained by Nori.
