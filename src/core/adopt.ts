/**
 * Reading the agent configuration a project folder already has, per spec §9's `init`.
 *
 * This is `compile` run backwards. The forward direction takes one cache entry and fans it out into
 * every configured target's directories; this takes those directories and folds them back into one
 * cache entry, so the two have to invert each other exactly — the same `agents.ts` table decides
 * both, which is what stops them drifting into disagreement about where a skill lives.
 *
 * Two rules carry most of the weight:
 *
 * **Where to look is a decision, not an observation.** Spec §6.6 forbids inferring which agents are
 * in play from which directories exist, because `.claude/` existing may be nori-skillsets' own prior output —
 * "detection reads its own tail". The targets arrive already chosen, and nothing here looks
 * anywhere else.
 *
 * **What nori-skillsets already owns is not adoptable.** `owned` is the set of paths the folder's compiled
 * manifest and ignore block account for. Without it, adopting a folder nori-skillsets compiled into would
 * copy nori-skillsets' own output into a new skillset and then compile it a second time, which is the
 * doubling §6.3 exists to prevent, reached from the other side.
 */

import fs from "node:fs/promises";
import path from "node:path";

import { type AgentTarget } from "./agents.js";
import { spliceBlocks } from "./blocks.js";
import { hashText } from "./digest.js";
import { templateMarkers } from "./template.js";
import { readTextTree, type TextFile } from "./textTree.js";

/** A skill or subagent taken out of a project, in the shape the cache stores it. */
export type AdoptedUnit = { name: string; files: Array<TextFile> };

/**
 * A unit two targets hold different copies of, with both copies kept.
 *
 * The mechanical read still picks the first-configured target's copy, and still says so. This is
 * the record that lets something later — `init --assist`, and nothing else today — choose the other
 * one, which used to be impossible because the loser was dropped the moment a winner was found.
 *
 * A command is carried as a one-file unit named for its relative path, so every contender has the
 * same shape whatever kind it is.
 */
export type AdoptedCollision = {
  kind: "skill" | "subagent" | "command";
  name: string;
  contenders: Array<{ from: string; unit: AdoptedUnit }>;
};

export type ProjectConfig = {
  /** The instruction prose, with nori-skillsets' own managed blocks removed. */
  instructions: string | undefined;
  /**
   * The project-relative instruction files whose prose was taken.
   *
   * The caller has to empty every one of them: the prose is compiled straight back into the same
   * file inside a managed block, so a file left holding it as well would carry it twice.
   */
  instructionFiles: Array<string>;
  skills: Array<AdoptedUnit>;
  subagents: Array<AdoptedUnit>;
  commands: Array<TextFile>;
  /** Where this looked, so a folder with nothing in it can say what was expected. */
  sources: Array<string>;
  problems: Array<string>;
  /** Units held in more than one differing copy, in the order the targets were read. */
  collisions: Array<AdoptedCollision>;
};

export type ReadProjectOptions = {
  root: string;
  /** The chosen targets, in the order that decides collisions. */
  targets: ReadonlyArray<AgentTarget>;
  /** Project-relative paths nori-skillsets already accounts for. */
  owned: ReadonlySet<string>;
};

const SKILL_ENTRY = "SKILL.md";
const SUBAGENT_ENTRY = "SUBAGENT.md";

const posix = (...parts: Array<string>): string => parts.join("/");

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

const exists = async (file: string): Promise<boolean> =>
  fs
    .lstat(file)
    .then(() => true)
    .catch(() => false);

/** The immediate subdirectories of a tree, sorted, or none where the tree is not there. */
const subdirectories = async (dir: string): Promise<Array<string>> => {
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

/** What a unit is, as one value, so two copies can be compared without walking them pairwise. */
const digestOf = (files: ReadonlyArray<TextFile>): string =>
  hashText(JSON.stringify(files.map((file) => [file.relative, file.contents])));

/** A command as a one-file unit, so every contender has the same shape whatever kind it is. */
const asUnit = (file: TextFile): AdoptedUnit => ({ name: file.relative, files: [file] });

type Claimed<T> = {
  value: T;
  from: string;
  /** The name as written, before it was lower-cased. */ key: string;
};

/**
 * Keeps the first target's copy of a name, reporting only a copy that actually differs.
 *
 * Byte-identical copies are the ordinary state of a folder compiled for two agents, because nori-skillsets
 * wrote both of them, so treating that as a conflict would put a warning on the common case.
 *
 * The key is lower-cased. Two names differing only in case cannot coexist on macOS or Windows, so
 * a cache entry holding both is one that breaks the moment it is copied to either; choosing here is
 * what keeps the skillset portable, and the choice is reported like any other.
 */
const keepFirst = <T>(
  into: Map<string, Claimed<T>>,
  key: string,
  value: T,
  from: string,
  differs: (left: T, right: T) => boolean,
  describe: (from: string, held: string) => string,
  problems: Array<string>,
  /** Called with both copies when they really are two copies of the same name. */
  dispute?: (held: Claimed<T>, next: Claimed<T>) => void,
): void => {
  const held = into.get(key.toLowerCase());
  if (held === undefined) {
    into.set(key.toLowerCase(), { value, from, key });
    return;
  }
  if (!differs(held.value, value)) {
    return;
  }
  problems.push(describe(from, held.from));
  // Names that differ only in case are not offered as a choice. Portability decided that one —
  // the two cannot coexist on macOS or Windows — so there is no preference left to express, and
  // offering it would invite an answer nori-skillsets would have to refuse.
  if (held.key === key) {
    dispute?.(held, { value, from, key });
  }
};

const values = <T>(held: Map<string, Claimed<T>>): Array<T> =>
  [...held.values()].map((one) => one.value);

/** Reads one project directory of units, each a directory holding an entry file. */
const readUnitDirectories = async (
  root: string,
  dir: string,
  problems: Array<string>,
  owned: ReadonlySet<string>,
): Promise<Array<AdoptedUnit>> => {
  const units: Array<AdoptedUnit> = [];
  for (const name of await subdirectories(path.join(root, dir))) {
    const files = await readTextTree({
      dir: path.join(root, dir, name),
      label: posix(dir, name),
      problems,
      accept: (relative) => !owned.has(posix(dir, name, relative)),
    });
    // Nothing left means the unit was entirely nori-skillsets' own output. There is no degradation to
    // report, only silence — the alternative is telling the user their compiled skill is damaged.
    if (files.length === 0) {
      continue;
    }
    if (!files.some((file) => file.relative === SKILL_ENTRY)) {
      problems.push(`${posix(dir, name)} has no ${SKILL_ENTRY}, so it was skipped`);
      continue;
    }
    units.push({ name, files });
  }
  return units;
};

/**
 * Reads one project directory of subagents, which the agents file flat as `<name>.md`.
 *
 * The name is the file's, because that is what both Claude Code and Cursor treat as the subagent's
 * identity. Nothing here opens the file to look for a `name:` in its frontmatter, which is also why
 * this needs no YAML parser: the compile puts the same file back under the same name.
 *
 * The walk is recursive because the agents scan recursively, so a subagent somebody filed in a
 * subfolder is a real one and a one-level read would miss it.
 */
const readSubagentFiles = async (
  root: string,
  dir: string,
  problems: Array<string>,
  owned: ReadonlySet<string>,
): Promise<Array<AdoptedUnit>> => {
  const files = await readTextTree({
    dir: path.join(root, dir),
    label: dir,
    problems,
    accept: (relative) => relative.endsWith(".md") && !owned.has(posix(dir, relative)),
  });
  const units: Array<AdoptedUnit> = [];
  for (const file of files) {
    // The compiled layout is flat — a unit named `reviewer` is written back as
    // `<subagentsDir>/reviewer.md` — so a nested one cannot round-trip. Adopting it anyway would
    // put a second copy beside the original instead of taking the original over, and the agent
    // would then read the same subagent twice.
    if (file.relative.includes("/")) {
      problems.push(
        `${posix(dir, file.relative)} is filed in a subdirectory, which nori-skillsets has nowhere to put, ` +
          "so it was not adopted",
      );
      continue;
    }
    units.push({
      name: path.basename(file.relative, ".md"),
      files: [{ relative: SUBAGENT_ENTRY, contents: file.contents }],
    });
  }
  return units;
};

/** How many entries sit in a directory nori-skillsets has no way to read. */
const countEntries = async (dir: string): Promise<number> =>
  fs
    .readdir(dir)
    .then((entries) => entries.length)
    .catch(() => 0);

export const readProjectConfig = async (options: ReadProjectOptions): Promise<ProjectConfig> => {
  const { root, targets, owned } = options;

  const problems: Array<string> = [];
  const sources: Array<string> = [];
  const disputes = new Map<string, AdoptedCollision>();

  /**
   * Records both copies of a name two targets disagree about.
   *
   * Keyed by kind and name so a skill and a subagent called the same thing stay separate, and
   * appending rather than replacing so a third target's copy joins the other two.
   */
  const dispute = (
    kind: AdoptedCollision["kind"],
    name: string,
    held: { from: string; unit: AdoptedUnit },
    next: { from: string; unit: AdoptedUnit },
  ): void => {
    const key = `${kind}:${name.toLowerCase()}`;
    const existing = disputes.get(key);
    if (existing === undefined) {
      disputes.set(key, { kind, name, contenders: [held, next] });
      return;
    }
    existing.contenders.push(next);
  };
  const skills = new Map<string, Claimed<AdoptedUnit>>();
  const subagents = new Map<string, Claimed<AdoptedUnit>>();
  const commands = new Map<string, Claimed<TextFile>>();
  const instructionFiles: Array<string> = [];
  const reportedDirs = new Set<string>();
  const reportedFiles = new Set<string>();
  let instructions: string | undefined;
  let instructionsFrom: string | undefined;

  const unitDiffers = (left: AdoptedUnit, right: AdoptedUnit): boolean =>
    digestOf(left.files) !== digestOf(right.files);

  for (const target of targets) {
    const instructionFile = target.instructionFile;
    if (instructionFile !== null) sources.push(instructionFile);

    const raw =
      instructionFile === null ? undefined : await readTextFile(path.join(root, instructionFile));
    if (instructionFile !== null && raw !== undefined) {
      // Splicing nothing in is how the block engine spells "remove every managed region", and it
      // refuses rather than repairing a file whose sentinels are broken. That refusal has to
      // propagate: guessing which prose was the user's would either drop their text or adopt
      // nori-skillsets' own, and both are silent losses.
      const stripped = spliceBlocks(raw, [], "html", instructionFile);
      if (!stripped.ok) {
        problems.push(`${stripped.message}, so its instructions were not adopted`);
      } else {
        const prose = stripped.text.trim();
        if (prose.length > 0) {
          if (instructions === undefined) {
            instructions = prose;
            instructionsFrom = instructionFile;
            instructionFiles.push(instructionFile);
          } else if (prose === instructions) {
            if (!instructionFiles.includes(instructionFile)) {
              instructionFiles.push(instructionFile);
            }
          } else {
            problems.push(
              `${instructionFile} was not adopted, because ${String(instructionsFrom)} ` +
                "holds different instructions and was read first",
            );
          }
        }
      }
    }

    if (target.skillsDir !== null) {
      sources.push(target.skillsDir);
      const dir = target.skillsDir;
      for (const unit of await readUnitDirectories(root, dir, problems, owned)) {
        keepFirst(
          skills,
          unit.name,
          unit,
          posix(dir, unit.name),
          unitDiffers,
          (from, held) =>
            `skill "${unit.name}" differs between ${held} and ${from}; ` +
            `the copy in ${held} is the one adopted`,
          problems,
          (held, next) =>
            dispute(
              "skill",
              unit.name,
              { from: held.from, unit: held.value },
              { from: next.from, unit: next.value },
            ),
        );
      }
    }

    if (target.subagentsDir !== null) {
      const dir = target.subagentsDir;
      // Codex reads TOML with required keys nori-skillsets has nowhere to get, which is the same wall the
      // forward direction hits when it declines to write them. Reporting the count is what keeps
      // that a stated gap rather than a silent one.
      if (target.subagentFormat !== "markdown") {
        const count = await countEntries(path.join(root, dir));
        if (count > 0 && !reportedDirs.has(dir)) {
          reportedDirs.add(dir);
          problems.push(
            `${dir} holds ${count} ${target.subagentFormat} subagent${count === 1 ? "" : "s"}, ` +
              "which nori-skillsets cannot read, so they were not adopted",
          );
        }
      } else {
        sources.push(dir);
        for (const unit of await readSubagentFiles(root, dir, problems, owned)) {
          keepFirst(
            subagents,
            unit.name,
            unit,
            posix(dir, `${unit.name}.md`),
            unitDiffers,
            (from, held) =>
              `subagent "${unit.name}" differs between ${held} and ${from}; ` +
              `the copy in ${held} is the one adopted`,
            problems,
            (held, next) =>
              dispute(
                "subagent",
                unit.name,
                { from: held.from, unit: held.value },
                { from: next.from, unit: next.value },
              ),
          );
        }
      }
    }

    if (target.commandsDir !== null) {
      sources.push(target.commandsDir);
      const dir = target.commandsDir;
      const files = await readTextTree({
        dir: path.join(root, dir),
        label: dir,
        problems,
        accept: (relative) => relative.endsWith(".md") && !owned.has(posix(dir, relative)),
      });
      for (const file of files) {
        keepFirst(
          commands,
          file.relative,
          file,
          posix(dir, file.relative),
          (left, right) => left.contents !== right.contents,
          (from, held) =>
            `command "${file.relative}" differs between ${held} and ${from}; ` +
            `the copy in ${held} is the one adopted`,
          problems,
          (held, next) =>
            dispute(
              "command",
              file.relative,
              { from: held.from, unit: asUnit(held.value) },
              { from: next.from, unit: asUnit(next.value) },
            ),
        );
      }
    }

    // A capability with a location in the table but no field in the cache is a gap of adoption's
    // own, and it is named for the same reason the compile names its own: a target is never told
    // it lost something, but a user is always told what stayed behind.
    for (const file of [target.mcpFile, target.statuslineFile]) {
      if (file === null || reportedFiles.has(file)) {
        continue;
      }
      if (await exists(path.join(root, file))) {
        reportedFiles.add(file);
        problems.push(`${file} is not something a skillset can carry, so it was not adopted`);
      }
    }
  }

  const adoptedSkills = values(skills);
  const adoptedSubagents = values(subagents);
  const adoptedCommands = values(commands);

  // A marker means one thing in a file somebody wrote by hand and another once it is compiled, so
  // the reader is told before their prose changes under them. Reported, never rewritten: escaping
  // it here would edit the text on its way into a package they are about to share.
  const markers = new Set<string>();
  for (const text of [
    ...(instructions === undefined ? [] : [instructions]),
    ...[...adoptedSkills, ...adoptedSubagents].flatMap((unit) =>
      unit.files.map((file) => file.contents),
    ),
    ...adoptedCommands.map((file) => file.contents),
  ]) {
    for (const marker of templateMarkers(text)) {
      markers.add(marker);
    }
  }
  for (const marker of [...markers].sort()) {
    problems.push(
      `${marker} is a template marker, so the compiled text will not be what was adopted`,
    );
  }

  return {
    instructions,
    instructionFiles,
    skills: adoptedSkills,
    subagents: adoptedSubagents,
    commands: adoptedCommands,
    sources: [...new Set(sources)],
    problems,
    collisions: [...disputes.values()],
  };
};
