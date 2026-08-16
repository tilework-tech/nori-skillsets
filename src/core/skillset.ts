/**
 * Reading a cache entry into the shape the compiler works on.
 *
 * `~/.nori/skillsets/<name>/` holds the intermediate representation: agent-neutral source whose
 * template markers are still unresolved, which is what makes one cached copy compilable for every
 * target. The tree mirrors spec §2.1's repo layout, plus the two trees §5.3's materialized
 * dependencies need:
 *
 * ```
 * nori.json                                  the unit's own manifest
 * AGENTS.md                                  instruction text, markers unresolved
 * inlined-skills/<skill>/SKILL.md            authored inside this skillset
 * inlined-subagents/<sub>/SUBAGENT.md
 * commands/<command>.md
 * skills/<skill>/                            materialized from a dependency
 * subagents/<sub>/
 * ```
 *
 * That choice makes §5.1's "IR → repo layout" transform, which is described nowhere, into the rule
 * "drop `skills/` and `subagents/`" — every other path is identical between the cache and the repo.
 * Telling the two apart by cross-referencing `nori.json`'s dependency keys instead would mean a
 * rename in one place silently reclassifying content in another.
 */

import fs from "node:fs/promises";
import path from "node:path";

import { readJsonFile } from "./fsutil.js";
import { parseManifest, type Manifest } from "./manifest.js";
import { validateUnitName } from "./names.js";
import { skillsetDir, skillsetsDir } from "./paths.js";
import { nearestMatches } from "./suggest.js";

export type UnitOrigin = "inlined" | "dependency";

export type SkillsetFile = { relative: string; contents: string };

/** A skill or subagent, with everything it ships and the version it can prove. */
export type SkillsetUnit = {
  name: string;
  /** Absent when nothing recorded one, which puts the unit at the bottom of any comparison. */
  version: string | undefined;
  origin: UnitOrigin;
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
  /** What a layer asserts it needs, as declared, whatever happens to be materialized. */
  floors: { skills: Record<string, string>; subagents: Record<string, string> };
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

const readBytes = async (file: string): Promise<Buffer | undefined> => {
  try {
    return await fs.readFile(file);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR" || code === "EISDIR") {
      return undefined;
    }
    throw err;
  }
};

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
 * `nori.json` is left behind: it describes the unit to nori, and copying it into an agent's skills
 * directory would put a file there that the agent has no use for.
 *
 * Anything that is not a plain, decodable text file is dropped **and named**. Node's recursive
 * `readdir` does not follow directory symlinks, so a link inside a unit cannot pull an unrelated
 * tree in — which is the posture to keep, but silently is the wrong way to keep it: this is content
 * somebody put there for the agent to read.
 */
const unitFiles = async (
  dir: string,
  label: string,
  problems: Array<string>,
): Promise<Array<SkillsetFile>> => {
  const names = await fs.readdir(dir, { recursive: true, withFileTypes: true });
  const files: Array<SkillsetFile> = [];
  for (const entry of names) {
    const absolute = path.join(entry.parentPath, entry.name);
    const relative = path.relative(dir, absolute).split(path.sep).join("/");
    if (relative === MANIFEST_FILE) {
      continue;
    }
    if (entry.isSymbolicLink()) {
      problems.push(
        `${label}/${relative} is a symlink, which nori does not follow, so it was skipped`,
      );
      continue;
    }
    if (!entry.isFile()) {
      continue;
    }
    const bytes = await readBytes(absolute);
    if (bytes === undefined) {
      continue;
    }
    const contents = bytes.toString("utf8");
    // Compiled output is text end to end, and the writer hashes decoded text. Carrying arbitrary
    // bytes would replace every invalid sequence with U+FFFD and write a corrupt file that still
    // looks installed.
    if (!Buffer.from(contents, "utf8").equals(bytes)) {
      problems.push(
        `${label}/${relative} is not text, which nori cannot compile, so it was skipped`,
      );
      continue;
    }
    files.push({ relative, contents });
  }
  return files.sort((left, right) => left.relative.localeCompare(right.relative));
};

/** The version a materialized unit recorded for itself, if it recorded a readable one. */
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
  origin: UnitOrigin,
  problems: Array<string>,
): Promise<Array<SkillsetUnit>> => {
  const dir = path.join(root, tree);
  const units: Array<SkillsetUnit> = [];
  for (const name of await unitDirectories(dir)) {
    const unitDir = path.join(dir, name);
    const files = await unitFiles(unitDir, `${tree}/${name}`, problems);
    if (!files.some((file) => file.relative === entryFile)) {
      problems.push(`${tree}/${name} has no ${entryFile}, so it was skipped`);
      continue;
    }
    units.push({
      name,
      version: await unitVersion(unitDir, `${tree}/${name}`, problems),
      origin,
      files,
    });
  }
  return units;
};

/**
 * Merges the authored units with the materialized ones.
 *
 * The authored copy wins: the author wrote one of these deliberately and merely depends on the
 * other, so it is the more specific statement of intent. There is one slot per name in the compiled
 * output either way, so the collision was always going to be reported — this reports it a step
 * earlier, where the two copies are still distinguishable.
 */
const mergeUnits = (
  inlined: ReadonlyArray<SkillsetUnit>,
  materialized: ReadonlyArray<SkillsetUnit>,
  kind: string,
  problems: Array<string>,
): Array<SkillsetUnit> => {
  const byName = new Map(inlined.map((unit) => [unit.name, unit]));
  for (const unit of materialized) {
    if (byName.has(unit.name)) {
      problems.push(
        `${kind} "${unit.name}" is both authored here and materialized from a dependency; ` +
          "the authored copy is the one that compiles",
      );
      continue;
    }
    byName.set(unit.name, unit);
  }
  return [...byName.values()].sort((left, right) => left.name.localeCompare(right.name));
};

const readCommands = async (
  root: string,
  problems: Array<string>,
): Promise<Array<SkillsetFile>> => {
  const dir = path.join(root, "commands");
  const files = await unitFiles(dir, "commands", problems).catch((err: NodeJS.ErrnoException) => {
    if (err.code === "ENOENT" || err.code === "ENOTDIR") {
      return [] as Array<SkillsetFile>;
    }
    throw err;
  });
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

/** The cache entries a mistyped name might have meant. */
const cachedNames = async (env: NodeJS.ProcessEnv): Promise<Array<string>> => {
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
export const readSkillset = async (
  name: string,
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

  const dir = skillsetDir(name, env);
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
  const skills = mergeUnits(
    await readUnits(dir, "inlined-skills", "SKILL.md", "inlined", problems),
    await readUnits(dir, "skills", "SKILL.md", "dependency", problems),
    "skill",
    problems,
  );
  const subagents = mergeUnits(
    await readUnits(dir, "inlined-subagents", "SUBAGENT.md", "inlined", problems),
    await readUnits(dir, "subagents", "SUBAGENT.md", "dependency", problems),
    "subagent",
    problems,
  );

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
      floors: {
        skills: parsed.value.dependencies?.skills ?? {},
        subagents: parsed.value.dependencies?.subagents ?? {},
      },
      problems,
    },
  };
};
