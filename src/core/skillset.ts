/**
 * Reading a skillset folder into the shape the compiler works on.
 *
 * A skillset folder holds agent-neutral source whose template markers are still unresolved, which is
 * what makes one copy compilable for every target:
 *
 * ```
 * nori.json                     the skillset's own manifest
 * AGENTS.md                     instruction text, markers unresolved
 * skills/<skill>/SKILL.md       every skill the skillset ships
 * agents/<sub>/SUBAGENT.md      every subagent the skillset ships
 * commands/<command>.md
 * hooks.json
 * ```
 *
 * `skills/` and `agents/` hold all of the skillset's units alike: the ones authored as members of
 * the skillset, and, in a release, the shared units copied in from the repository's top-level
 * `skills/` and `agents/`. A copied unit carries its own `nori.json` recording its name and version;
 * a member has none. Nothing else distinguishes them, so the reader does not either — it keeps only
 * the version, when a unit records one.
 */

import fs from "node:fs/promises";
import path from "node:path";

import { readJsonFile } from "./fsutil.js";
import { parseManifest, type Manifest } from "./manifest.js";
import { validateUnitName } from "./names.js";
import { skillsetDir, skillsetsDir } from "./paths.js";
import { nearestMatches } from "./suggest.js";
import { readTextTree, type TextFile } from "./textTree.js";

/** `executable` is set only for a skill's file that Git records as executable, never inferred. */
export type SkillsetFile = TextFile & { executable?: true };

/** A skill or subagent, with everything it ships and the version it can prove. */
export type SkillsetUnit = {
  name: string;
  /** Absent when the unit carries no readable `nori.json`. Shown only; never compared. */
  version: string | undefined;
  files: Array<SkillsetFile>;
};

export type Skillset = {
  name: string;
  dir: string;
  manifest: Manifest;
  /** The instruction text, or absent for a skillset that contributes only skills. */
  instructions: string | undefined;
  skills: Array<SkillsetUnit>;
  subagents: Array<SkillsetUnit>;
  commands: Array<SkillsetFile>;
  /** Hooks as read from `hooks.json` at the skillset folder root, or absent when there are none. */
  hooks: Record<string, unknown> | undefined;
  /** Everything that degraded this entry without making it unusable. */
  problems: Array<string>;
};

export type ReadSkillsetFailureCode = "INVALID_NAME" | "SKILLSET_NOT_FOUND" | "SKILLSET_INVALID";

export type ReadSkillsetResult =
  | { ok: true; skillset: Skillset }
  | {
      ok: false;
      code: ReadSkillsetFailureCode;
      message: string;
      suggestions: Array<string>;
    };

/** `AGENTS.md` is the cross-agent name; `CLAUDE.md` is what skillsets written for v1 carry. */
const INSTRUCTION_FILES = ["AGENTS.md", "CLAUDE.md"];

const MANIFEST_FILE = "nori.json";

const readTextFile = async (file: string): Promise<string | undefined> => {
  try {
    return await fs.readFile(file, "utf8");
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR" || code === "EISDIR") {
      return undefined;
    }
    throw err;
  }
};

/** The immediate subdirectories of a tree, sorted, or none when the tree is not there. */
const unitDirectories = async (dir: string): Promise<Array<string>> => {
  const entries = await fs
    .readdir(dir, { withFileTypes: true })
    .catch((err: NodeJS.ErrnoException) => {
      if (err.code === "ENOENT" || err.code === "ENOTDIR") {
        return [];
      }
      throw err;
    });
  return entries
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
    .map((entry) => entry.name)
    .sort();
};

/**
 * Every file a unit ships, as paths relative to the unit directory.
 *
 * `nori.json` is left behind: it describes the unit to nori-skillsets, and copying it into an agent's skills
 * directory would put a file there that the agent has no use for.
 *
 * `binaryExcept` keeps a skill's binary supporting files (images, archives) as bytes. The entry file
 * named there must still be text, since it is what the agent reads and what templates expand in.
 */
const unitFiles = async (
  dir: string,
  label: string,
  problems: Array<string>,
  binaryExcept?: string,
): Promise<Array<SkillsetFile>> =>
  readTextTree({
    dir,
    label,
    problems,
    accept: (relative) => relative !== MANIFEST_FILE,
    ...(binaryExcept === undefined ? {} : { keepBinary: (relative) => relative !== binaryExcept }),
  });

/** The version a unit's `nori.json` records, if it carries a readable one. */
const unitVersion = async (
  dir: string,
  label: string,
  problems: Array<string>,
): Promise<string | undefined> => {
  const read = await readJsonFile(path.join(dir, MANIFEST_FILE));
  if (read.status === "absent") {
    return undefined;
  }
  if (read.status !== "ok") {
    problems.push(`${label} has an unreadable ${MANIFEST_FILE}, so it compiles without a version`);
    return undefined;
  }
  const parsed = parseManifest(read.value);
  if (!parsed.ok) {
    problems.push(`${label} has an invalid ${MANIFEST_FILE}, so it compiles without a version`);
    return undefined;
  }
  return parsed.value.version;
};

/**
 * Reads one tree of units.
 *
 * A directory with no entry file is skipped and named rather than compiled into a skill an agent
 * would find empty — Principle 7, where a damaged unit degrades that unit and not the whole read.
 */
const readUnits = async (
  root: string,
  tree: string,
  entryFile: string,
  problems: Array<string>,
): Promise<Array<SkillsetUnit>> => {
  const dir = path.join(root, tree);
  const units: Array<SkillsetUnit> = [];
  for (const name of await unitDirectories(dir)) {
    const unitDir = path.join(dir, name);
    // Only skills carry supporting files to a target; a subagent is its entry file alone.
    const files = await unitFiles(
      unitDir,
      `${tree}/${name}`,
      problems,
      tree === "skills" ? entryFile : undefined,
    );
    if (!files.some((file) => file.relative === entryFile)) {
      problems.push(`${tree}/${name} has no ${entryFile}, so it was skipped`);
      continue;
    }
    units.push({
      name,
      version: await unitVersion(unitDir, `${tree}/${name}`, problems),
      files,
    });
  }
  return units;
};

const readCommands = async (
  root: string,
  problems: Array<string>,
): Promise<Array<SkillsetFile>> => {
  const files = await unitFiles(path.join(root, "commands"), "commands", problems);
  return files.filter((file) => file.relative.endsWith(".md"));
};

/** The instruction text, and a note when a second candidate is sitting there being ignored. */
const readInstructions = async (
  root: string,
  problems: Array<string>,
): Promise<string | undefined> => {
  let chosen: { name: string; contents: string } | undefined;
  for (const name of INSTRUCTION_FILES) {
    const contents = await readTextFile(path.join(root, name));
    if (contents === undefined) {
      continue;
    }
    if (chosen === undefined) {
      chosen = { name, contents };
      continue;
    }
    problems.push(`${name} is ignored because ${chosen.name} is there and takes precedence`);
  }
  return chosen?.contents;
};

/**
 * The cache entries a mistyped name might have meant.
 *
 * Deliberately not `listUnits`, which requires a `nori.json`: an entry whose manifest is missing or
 * damaged is still a directory the user named, and leaving it out of the candidates would answer a
 * typo for a broken skillset with "no such thing" instead of the name they meant.
 */
export const cachedNames = async (env: NodeJS.ProcessEnv): Promise<Array<string>> => {
  const entries = await fs
    .readdir(skillsetsDir(env), { withFileTypes: true })
    .catch((err: NodeJS.ErrnoException) => {
      if (err.code === "ENOENT" || err.code === "ENOTDIR") {
        return [];
      }
      throw err;
    });
  return entries
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
    .map((entry) => entry.name);
};

/**
 * Reads a cache entry by the directory name that addresses it.
 *
 * A damaged `nori.json` on the entry itself is a refusal rather than a degradation, unlike one on a
 * unit inside it: the compiled manifest records a layer's version, so a layer that cannot say what
 * version it is has nothing to record. This is the case increment 1 deferred as "client behaviour
 * when a directly-addressed unit has a malformed manifest".
 */
export const readSkillsetAt = async (
  name: string,
  dir: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<ReadSkillsetResult> => {
  const nameProblems = validateUnitName(name);
  if (nameProblems.length > 0) {
    return {
      ok: false,
      code: "INVALID_NAME",
      message: `${JSON.stringify(name)} does not name a skillset: ${nameProblems.join("; ")}`,
      suggestions: [],
    };
  }

  const read = await readJsonFile(path.join(dir, MANIFEST_FILE));

  if (read.status === "absent") {
    return {
      ok: false,
      code: "SKILLSET_NOT_FOUND",
      message: `no skillset named ${JSON.stringify(name)} in ${skillsetsDir(env)}`,
      suggestions: nearestMatches(name, await cachedNames(env)),
    };
  }
  if (read.status !== "ok") {
    return {
      ok: false,
      code: "SKILLSET_INVALID",
      message: `${path.join(dir, MANIFEST_FILE)} could not be read: ${read.message}`,
      suggestions: [],
    };
  }
  const parsed = parseManifest(read.value);
  if (!parsed.ok) {
    return {
      ok: false,
      code: "SKILLSET_INVALID",
      message: `${path.join(dir, MANIFEST_FILE)} is not a valid manifest:\n${parsed.message}`,
      suggestions: [],
    };
  }

  const problems: Array<string> = [];
  const instructions = await readInstructions(dir, problems);
  const skills = await readUnits(dir, "skills", "SKILL.md", problems);
  const subagents = await readUnits(dir, "agents", "SUBAGENT.md", problems);

  const hooksRead = await readJsonFile(path.join(dir, "hooks.json"));
  let hooks: Record<string, unknown> | undefined;
  if (hooksRead.status === "ok") {
    hooks = hooksRead.value as Record<string, unknown>;
  } else if (hooksRead.status !== "absent") {
    problems.push(`hooks.json could not be read: ${hooksRead.message}`);
  }

  return {
    ok: true,
    skillset: {
      name,
      dir,
      manifest: parsed.value,
      instructions,
      skills,
      subagents,
      commands: await readCommands(dir, problems),
      hooks,
      problems,
    },
  };
};

/** Reads a legacy cache entry without changing its contents. */
export const readSkillset = (
  name: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<ReadSkillsetResult> => {
  const problems = validateUnitName(name);
  if (problems.length)
    return Promise.resolve({
      ok: false,
      code: "INVALID_NAME",
      message: `${JSON.stringify(name)} does not name a skillset: ${problems.join("; ")}`,
      suggestions: [],
    });
  return readSkillsetAt(name, skillsetDir(name, env), env);
};
