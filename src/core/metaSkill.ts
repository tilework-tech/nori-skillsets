/**
 * The meta-skill this package bundles, as a layer the compiler can merge.
 *
 * Spec §9 asks for a skill that "teaches agents to drive the CLI", calling it rather than reading
 * the manifest, so the manifest stays an implementation detail and the agent learns one tool
 * instead of a file format plus a tool. §6.4 leans on it a second time, as the place a refusal
 * sends the reader. Both mean it has to be present wherever nori-skillsets is managing a folder, rather than
 * being something a user opts into.
 *
 * It is a *layer* rather than a file the compiler injects, because that is what makes an override
 * work: a skillset shipping a skill of the same name goes through the ordinary selection pass, wins
 * on the last-wins tie-break, and is reported. An injected file would collide with it into
 * `PATH_DUPLICATED`, and nori-skillsets would write neither.
 *
 * The unit deliberately carries **no version**. Selection is highest-wins and a version present
 * beats one absent, so a built-in that declared the CLI's version would outrank a skillset that
 * pinned its own copy at an older one and quietly reinstate itself over the author's choice.
 */

import path from "node:path";

import type { Manifest } from "./manifest.js";
import { packageRoot, packageVersion } from "./pkg.js";
import type { Skillset } from "./skillset.js";
import { readTextTree } from "./textTree.js";

/**
 * The layer name, reserved by {@link validateUnitName} so no cache entry can take it.
 *
 * It reaches a reader through `status` and `explain`, which is the whole reason it is short: those
 * print it once per line.
 */
export const META_LAYER_NAME = "nori";

/** The skill's name, which is also the directory every agent reads it from. */
export const META_SKILL_NAME = "nori-skillsets";

const ENTRY_FILE = "SKILL.md";

/**
 * Overrides where the bundled asset is read from.
 *
 * A seam for pointing nori-skillsets at a different copy of its own skill, and the only way a test can
 * exercise a changed or absent asset without touching the shipped one. It is deliberately *not*
 * the sanctioned way to turn the meta-skill off — pointing it at an empty directory degrades the
 * compile and says so on every run, where the supported override is a layer of your own shipping a
 * skill of that name.
 */
const DIR_OVERRIDE = "NORI_META_SKILL_DIR";

export type MetaSkillLoad = {
  /** Absent when the asset did not ship, which degrades the compile rather than failing it. */
  layer?: Skillset;
  problems: Array<string>;
};

/** Normalised exactly as `NORI_HOME` is: blank means unset, and a relative value is resolved. */
export const metaSkillDir = (env: NodeJS.ProcessEnv = process.env): string => {
  const override = env[DIR_OVERRIDE]?.trim();
  if (override !== undefined && override.length > 0) {
    return path.resolve(override);
  }
  return path.join(packageRoot, "assets", "meta-skill");
};

/**
 * Reads the bundled asset into a layer, or reports why there is none.
 *
 * A missing asset is a packaging defect, and Principle 7 says a defect degrades what it affects
 * rather than failing the run — a compile that aborted here would wedge every folder on the machine
 * over a file nobody asked for. CI is where the defect is meant to be caught instead, by asserting
 * the packed tarball carries it.
 */
export const loadMetaSkill = async (
  env: NodeJS.ProcessEnv = process.env,
): Promise<MetaSkillLoad> => {
  const dir = metaSkillDir(env);
  const problems: Array<string> = [];
  const files = await readTextTree({ dir, label: META_SKILL_NAME, problems });

  if (!files.some((file) => file.relative === ENTRY_FILE)) {
    return {
      problems: [
        ...problems,
        `the meta-skill bundled with nori-skillsets has no ${ENTRY_FILE} in ${dir}, so it was not compiled ` +
          "in. Reinstall nori-skillsets to get it back",
      ],
    };
  }

  const manifest: Manifest = {
    name: META_LAYER_NAME,
    version: packageVersion(),
    type: "skillset",
  };

  // The problems go to the layer, not to both. `compile` reports a layer's own problems prefixed
  // with its name, so returning them here as well printed every degradation twice in one run.
  return {
    layer: {
      name: META_LAYER_NAME,
      dir,
      manifest,
      instructions: undefined,
      skills: [{ name: META_SKILL_NAME, version: undefined, origin: "inlined", files }],
      subagents: [],
      commands: [],
      hooks: undefined,
      floors: { skills: {}, subagents: {} },
      problems,
    },
    problems: [],
  };
};
