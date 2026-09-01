/**
 * `edit` — report where a skillset's source lives, so a change can be made where it survives.
 *
 * The conventional `edit` verb runs `$VISUAL`/`$EDITOR`. This one does not, and the reason is not
 * only that the CLI runs no subprocesses: there is no convention that a tool prints a path when it
 * is not on a TTY, and the attested pattern is the opposite — `edit` stays interactive and the
 * non-interactive half is a separately named verb (`systemctl cat`, `crontab -l`, `git config
 * --list`, `npm root`). systemd was asked for exactly the TTY-conditional behaviour this would need
 * and refused it, shipping an explicit `--stdin` flag instead. This verb is the read half of that
 * pair, and one path on stdout is what makes `cd "$(nori-skillsets edit foo)"` work.
 *
 * With no name it answers for the folder's own top layer, which is the step §9's meta-skill loop
 * otherwise hand-waves as "edit the layer under `dir`".
 *
 * It deliberately does not go through `readSkillset`. A cache entry whose manifest is damaged or
 * missing is precisely the one somebody needs to open, so this verb checks that the directory is
 * there and stops — it is the one verb that must work on a broken unit.
 */

import fs from "node:fs/promises";

import { loadCompiledManifest, type CompiledManifestFailureCode } from "../core/compiled.js";
import { validateUnitName } from "../core/names.js";
import { skillsetDir, skillsetsDir } from "../core/paths.js";
import { cachedNames } from "../core/skillset.js";
import { nearestMatches } from "../core/suggest.js";

export type EditFailureCode =
  CompiledManifestFailureCode | "INVALID_NAME" | "SKILLSET_NOT_FOUND" | "NO_STACK";

export type EditOptions = {
  /** The skillset to locate. Omit for the last layer compiled into `root`. */
  name?: string;
  root: string;
};

export type EditSuccess = {
  ok: true;
  name: string;
  dir: string;
  /** True when the name came from the folder's recorded stack rather than from the caller. */
  fromStack: boolean;
};

export type EditFailure = {
  ok: false;
  code: EditFailureCode;
  message: string;
  suggestions: Array<string>;
  /** True when the CLI could have rejected this input before running anything. */
  usage: boolean;
};

export type EditResult = EditSuccess | EditFailure;

const failure = (
  code: EditFailureCode,
  message: string,
  suggestions: Array<string> = [],
  usage = false,
): EditFailure => ({ ok: false, code, message, suggestions, usage });

/** The last layer compiled into a folder, which is the one whose content wins. */
const topLayer = async (root: string): Promise<{ ok: true; name: string } | EditFailure> => {
  const load = await loadCompiledManifest(root);
  if (load.status === "failed") {
    return failure(load.code, load.message);
  }
  if (load.status === "absent") {
    return failure(
      "NO_STACK",
      `nothing has been compiled into ${root}, so there is no layer to edit. ` +
        "Name a skillset instead",
    );
  }
  const top = load.manifest.layers.at(-1);
  if (top === undefined) {
    return failure(
      "NO_STACK",
      `the stack recorded in ${root} is empty, so there is no layer to edit. ` +
        "Name a skillset instead",
    );
  }
  return { ok: true, name: top.name };
};

export const editSkillset = async (
  options: EditOptions,
  env: NodeJS.ProcessEnv = process.env,
): Promise<EditResult> => {
  const fromStack = options.name === undefined;
  let name = options.name;
  if (name === undefined) {
    const chosen = await topLayer(options.root);
    if (!chosen.ok) {
      return chosen;
    }
    name = chosen.name;
  }

  const problems = validateUnitName(name);
  if (problems.length > 0) {
    // A name out of the manifest was not typed here, so it is a damaged record rather than misuse.
    return failure(
      "INVALID_NAME",
      `${JSON.stringify(name)} does not name a skillset: ${problems.join("; ")}`,
      [],
      !fromStack,
    );
  }

  const dir = skillsetDir(name, env);
  const there = await fs.stat(dir).then(
    (stats) => stats.isDirectory(),
    () => false,
  );
  if (!there) {
    return failure(
      "SKILLSET_NOT_FOUND",
      fromStack
        ? `${JSON.stringify(name)} is the last layer compiled into ${options.root}, but there is ` +
            `no such skillset in ${skillsetsDir(env)}`
        : `no skillset named ${JSON.stringify(name)} in ${skillsetsDir(env)}`,
      nearestMatches(name, await cachedNames(env)),
    );
  }

  return { ok: true, name, dir, fromStack };
};
