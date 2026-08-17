/**
 * `export` — write one skillset out as a Claude Code plugin directory.
 *
 * Spec §6.8's separate distribution path. The verb is `export` rather than `pack` because every
 * comparable `pack`/`package` verb in the ecosystem emits a single archive file — npm, cargo, helm,
 * vsce, and Anthropic's own `mcpb pack` — while this emits a directory; and because `docker save`
 * versus `docker export` already fixes the distinction this needs, where `save` is native and
 * round-trippable and `export` converts into a foreign representation, one way.
 *
 * **It creates its destination and refuses one that already exists, so it never removes anything it
 * did not make in the same call.** That is `git clone`'s behaviour, and it is a position rather than
 * an omission:
 * a directory-emitting tool that assumes it owns its destination is how MkDocs erased a home
 * directory, how Jekyll came to document that it removes files it did not create, and how
 * clean-webpack-plugin deleted outside the project with its safety flag off. There is no `--force`,
 * because forcing could only mean writing into a directory whose contents nothing here tracks —
 * and unlike a project compile, plugin mode has no manifest that would make that safe.
 */

import fs from "node:fs/promises";
import path from "node:path";

import { writeTextAtomic } from "../core/fsutil.js";
import { validateUnitName } from "../core/names.js";
import { buildPlugin, type PluginNote } from "../core/plugin.js";
import { readSkillset, type ReadSkillsetFailureCode } from "../core/skillset.js";

/**
 * What a plugin name may be: lowercase letters, digits and hyphens, and nothing else.
 *
 * Narrower than `validateUnitName`, which permits `.` and `_`. A space is a hard load error, and
 * anything outside this set blocks the marketplace sync; the name is also the prefix an agent sees
 * in `/name:skill`. So a name outside it is refused rather than rewritten — rewriting would collide,
 * since `a.b` and `a_b` both become `a-b`. Interior runs of hyphens are deliberately allowed: the
 * rule the refusal states is exactly this character set, and a message that rejects a name already
 * satisfying the rule it quotes leaves the reader with no next action.
 */
const PORTABLE_NAME = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;

export type ExportFailureCode =
  | ReadSkillsetFailureCode
  | "NAME_NOT_PORTABLE"
  | "ALREADY_EXISTS"
  | "PARENT_UNUSABLE"
  | "DESTINATION_UNWRITABLE";

export type ExportOptions = {
  name: string;
  /**
   * Where to write the plugin, used as given.
   *
   * Resolving a relative path is the CLI layer's job, because it is the only layer that may ask what
   * the working directory is.
   */
  dir: string;
};

export type ExportSuccess = {
  ok: true;
  name: string;
  /** Absolute, because the path is printed for another command to take. */
  dir: string;
  /** Everything the reader of this plugin has to be told about what it is getting. */
  notes: Array<PluginNote>;
};

export type ExportFailure = {
  ok: false;
  code: ExportFailureCode;
  message: string;
  suggestions: Array<string>;
  /** True when the CLI could have rejected this input before running anything. */
  usage: boolean;
};

export type ExportResult = ExportSuccess | ExportFailure;

const failure = (
  code: ExportFailureCode,
  message: string,
  suggestions: Array<string> = [],
  usage = false,
): ExportFailure => ({ ok: false, code, message, suggestions, usage });

export const exportSkillset = async (
  options: ExportOptions,
  env: NodeJS.ProcessEnv = process.env,
): Promise<ExportResult> => {
  // Both name rules are checked before anything is read, so the answer never depends on whether the
  // cache happens to hold the name — and both are things the CLI could have rejected up front,
  // which is what makes them usage errors rather than runs that failed. Nori's own rule goes first:
  // a name this tool would not accept at all is not a name to suggest forking under a new spelling.
  const nameProblems = validateUnitName(options.name);
  if (nameProblems.length > 0) {
    return failure(
      "INVALID_NAME",
      `${JSON.stringify(options.name)} does not name a skillset: ${nameProblems.join("; ")}`,
      [],
      true,
    );
  }
  if (!PORTABLE_NAME.test(options.name)) {
    return failure(
      "NAME_NOT_PORTABLE",
      `${JSON.stringify(options.name)} cannot name a Claude plugin, which takes lowercase ` +
        "letters, digits and hyphens only. Run " +
        `\`nori-skillsets fork ${options.name} <hyphenated-name>\` and export that instead`,
      [],
      true,
    );
  }

  const read = await readSkillset(options.name, env);
  if (!read.ok) {
    return failure(read.code, read.message, read.suggestions, read.code === "INVALID_NAME");
  }

  const { skillset } = read;
  const build = buildPlugin(skillset);
  const dir = options.dir;

  try {
    // Non-recursive, so the OS reports EEXIST atomically rather than this having to look first and
    // write second. A destination taken by a plain file is covered by the same answer.
    await fs.mkdir(dir);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "EEXIST") {
      return failure(
        "ALREADY_EXISTS",
        `${dir} already exists, and export never writes into a directory it did not create; ` +
          "pick a path that is free, or remove that one first",
      );
    }
    // Two different causes, so two different sentences: one says to create the parent, the other
    // says the path already runs through a file. A bare errno would say neither.
    if (code === "ENOENT") {
      return failure(
        "PARENT_UNUSABLE",
        `${path.dirname(dir)} does not exist, so ${dir} cannot be created there; create the ` +
          "parent directory first, or pick a destination inside one that exists",
      );
    }
    if (code === "ENOTDIR") {
      return failure(
        "PARENT_UNUSABLE",
        `${path.dirname(dir)} is not a directory, so ${dir} cannot be created inside it`,
      );
    }
    if (code === "EACCES" || code === "EPERM") {
      return failure(
        "DESTINATION_UNWRITABLE",
        `${dir} cannot be created: ${path.dirname(dir)} is not writable by this user`,
      );
    }
    throw err;
  }

  try {
    for (const file of build.files) {
      const target = path.join(dir, file.path);
      await fs.mkdir(path.dirname(target), { recursive: true });
      await writeTextAtomic(target, file.contents);
    }
  } catch (err) {
    // Refusing an existing destination is what makes this necessary: an abandoned directory would
    // block the obvious retry at a path the user never created, with no flag to override it.
    await fs.rm(dir, { recursive: true, force: true });
    throw err;
  }

  return { ok: true, name: skillset.name, dir, notes: build.notes };
};
