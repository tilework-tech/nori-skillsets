import fs from "node:fs/promises";
import path from "node:path";

import { writeJsonAtomic } from "../core/fsutil.js";
import { parseManifest } from "../core/manifest.js";
import { validateUnitName } from "../core/names.js";
import { skillsetDir } from "../core/paths.js";

export const DEFAULT_VERSION = "1.0.0";

export type NewSkillsetOptions = {
  name: string;
  version?: string;
  description?: string;
  owner?: string;
  license?: string;
  keywords?: Array<string>;
};

export type NewSkillsetResult =
  | { ok: true; name: string; dir: string }
  | { ok: false; code: "INVALID_NAME" | "INVALID_MANIFEST" | "ALREADY_EXISTS"; message: string };

/** Builds the manifest, dropping unsupplied optional fields rather than writing them as null. */
const buildManifest = (options: NewSkillsetOptions): Record<string, unknown> => {
  const manifest: Record<string, unknown> = {
    name: options.name,
    version: options.version ?? DEFAULT_VERSION,
    type: "skillset",
  };
  const optional = {
    description: options.description,
    owner: options.owner,
    license: options.license,
    keywords: options.keywords,
  };
  for (const [key, value] of Object.entries(optional)) {
    if (value !== undefined) {
      manifest[key] = value;
    }
  }
  return manifest;
};

export const newSkillset = async (
  options: NewSkillsetOptions,
  env: NodeJS.ProcessEnv = process.env,
): Promise<NewSkillsetResult> => {
  const nameProblems = validateUnitName(options.name);
  if (nameProblems.length > 0) {
    return { ok: false, code: "INVALID_NAME", message: nameProblems.join("\n") };
  }

  // Any name reaching here has already been validated, so a containment failure would be a bug in
  // the validator rather than bad input; let it bubble with its stack intact.
  const dir = skillsetDir(options.name, env);

  const draft = buildManifest(options);
  const parsed = parseManifest(draft);
  if (!parsed.ok) {
    return { ok: false, code: "INVALID_MANIFEST", message: parsed.message };
  }

  // A non-recursive mkdir is the guarantee: the OS reports EEXIST atomically, so two concurrent
  // creations cannot both believe the name was free and clobber each other.
  await fs.mkdir(path.dirname(dir), { recursive: true });
  try {
    await fs.mkdir(dir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EEXIST") {
      throw err;
    }
    return {
      ok: false,
      code: "ALREADY_EXISTS",
      message: `${dir} already exists; pick a different name or remove it first`,
    };
  }

  await writeJsonAtomic(path.join(dir, "nori.json"), draft);
  await fs.writeFile(path.join(dir, "AGENTS.md"), "", "utf8");

  return { ok: true, name: options.name, dir };
};
