# Noridoc: assets

Path: @/assets

### Overview

- Package content shipped beside compiled TypeScript.
- The bundled skill teaches agents the supported repository editing and application workflow.

### How it fits into the larger codebase

- [meta-skill/SKILL.md](meta-skill/SKILL.md) is loaded by [metaSkill.ts](../src/core/metaSkill.ts) and enters ordinary compilation at lowest precedence.
- Package metadata includes assets because TypeScript compilation does not copy non-TypeScript files.

### Core Implementation

- Every nonempty stack includes the bundled skill unless authored content overrides its name. It receives normal target mapping and ownership protection.
- The instructions direct agents to source checkout editing, local preview, Git release tags, and the standalone lock utility.

### Things to Know

- The body passes through template expansion like other source. Do not add unintended live template markers.
- `unlayer --all` removes owned bundled output using the same writer as other files.
- Keep the skill interface aligned with [CLI help](../src/cli/help.ts) and [README](../README.md).

Created and maintained by Nori.
