# Noridoc: assets

Path: @/assets

### Overview

- Content this package **ships** rather than compiles: files that are read at runtime and delivered into a user's project verbatim, not TypeScript.
- Today that is the bundled meta-skill under `meta-skill/`, the skill body that teaches a coding agent how to drive this CLI from inside a project the CLI has compiled.
- Nothing here is imported. It is located on disk at runtime and read as text, so the same file serves a source checkout and an installed package.

### How it fits into the larger codebase

- [core/metaSkill.ts](../src/core/metaSkill.ts) is the only reader. It walks this directory with the shared text-tree reader and returns an ordinary in-memory skillset — layer `nori`, one skill named for the directory every agent reads it from — which [commands/stack.ts](../src/commands/stack.ts) hands to `compile` as the built-in layer. See [src/core/docs.md](../src/core/docs.md) for what the compiler then does with it.
- [core/pkg.ts](../src/core/pkg.ts) is how it is found: the package root resolved by relative depth from `import.meta.url`. `NORI_META_SKILL_DIR` redirects the read, which is how tests exercise a changed asset and a missing one without touching the shipped copy.
- Published because `package.json`'s `files` lists `assets` alongside `dist`. `tsc` copies no markdown, so this cannot live inside `dist/`; CI checks the packed tarball rather than the working tree, since a nested ignore file under a listed directory silently overrides the listing.
- Spec §9 is why the skill exists at all, and §6.4 leans on it a second time as the place an edit-detection refusal sends the reader.

### Core Implementation

- `meta-skill/SKILL.md` carries agent frontmatter (`name`, `description`) and prose. The description is the trigger surface — it names the situations that should make an agent reach for it: a `NORI MANAGED BLOCK` marker, a refused compile, a mention of layers or skillsets.
- It is a **pointer document, not an enumeration**. It teaches the loop — ask `status` what is compiled, ask `explain` who owns a path, ask `edit` which directory holds that layer's source, change the file there, recompile with `switch` — and defers the flag surface to `--help`, so it cannot fall out of step with the tool. Every step of that loop names a verb rather than a location, which is why the edit step points at `edit <layer>` rather than at the cache directory as a whole: a reader given the whole cache still has to work out which subdirectory holds the layer that owns the file they just asked about.
- It states the ground rules the CLI enforces: the compiled files are generated, editing one works only until the next compile refuses it, and `.nori/manifest.json` is an implementation detail whose shape will change while the verbs will not.

### Things to Know

- **The body is compiled, not copied.** Every file the compiler emits goes through template expansion, and a code fence is not an escape, so a live `{{…}}` marker here would be rewritten on its way to the agent. A test compares the written file against the loaded asset for exactly this reason.
- **The body must be byte-stable across runs.** A generated skill that rewrote itself on every compile would put a diff in front of the user each time; a recompile with an unchanged asset reports the path `unchanged`, and a CLI upgrade that changes the asset reports it `written`.
- **Every verb this file names must exist.** A skill that tells an agent to run a verb the CLI does not have sends it down a path that exits `2`. The suite extracts the verbs mentioned here and invokes each one's `--help`, so the check is against the real CLI rather than a list kept alongside it.
- Once compiled, this file is an ordinary owned path: it is edit-detected, listed in the project's `.gitignore` block, and removed when the stack empties. It is not exempt from anything.

Created and maintained by Nori.
