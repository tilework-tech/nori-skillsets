import fs from "node:fs/promises";
import path from "node:path";

import { skillsetDir } from "../core/paths.js";
import type { TmpHome } from "./tmpHome.js";

/**
 * A cache entry to put on disk, in the shape the compiler reads.
 *
 * Written directly rather than through `nori new`, so a test can describe a skillset that no verb
 * can currently produce — a materialized dependency, a damaged manifest, a skill carrying reference
 * files — without waiting for `download` to exist.
 */
export type SkillsetSpec = {
  version?: string;
  /** Body of the instruction file. Omit for a skillset that has none. */
  instructions?: string;
  /** Defaults to `AGENTS.md`; set to `CLAUDE.md` to exercise the fallback. */
  instructionsFile?: string;
  /** Raw `nori.json` text, for manifests no writer would produce. Overrides every other field. */
  rawManifest?: string;
  dependencies?: { skills?: Record<string, string>; subagents?: Record<string, string> };
  /** Skills authored inside this skillset, as unit name -> relative path -> contents. */
  inlinedSkills?: Record<string, Record<string, string>>;
  /** Skills materialized from a dependency, as unit name -> its version and files. */
  skills?: Record<string, { version?: string; files: Record<string, string> }>;
  /** Subagents authored inside this skillset, as unit name -> `SUBAGENT.md` contents. */
  inlinedSubagents?: Record<string, string>;
  subagents?: Record<string, { version?: string; body: string }>;
  /** Commands, as file name (without `.md`) -> contents. */
  commands?: Record<string, string>;
  /** Hooks, as a JSON-serializable object written to `hooks.json` at the cache entry root. */
  hooks?: Record<string, unknown>;
  /**
   * Files written verbatim under the skillset directory, as relative path -> contents.
   *
   * For content no writer would produce — a second instruction file, a damaged unit manifest — so
   * that a test never has to spell the cache layout out a second time.
   */
  extraFiles?: Record<string, string>;
};

const writeFile = async (file: string, contents: string): Promise<void> => {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, contents, "utf8");
};

const writeUnit = async (
  dir: string,
  name: string,
  type: "skill" | "subagent",
  version: string | undefined,
  files: Record<string, string>,
): Promise<void> => {
  for (const [relative, contents] of Object.entries(files)) {
    await writeFile(path.join(dir, name, relative), contents);
  }
  if (version !== undefined) {
    await writeFile(
      path.join(dir, name, "nori.json"),
      `${JSON.stringify({ name, version, type }, null, 2)}\n`,
    );
  }
};

/** Puts a skillset in the cache and returns its directory. */
export const writeSkillset = async (
  tmp: TmpHome,
  name: string,
  spec: SkillsetSpec = {},
): Promise<string> => {
  const dir = skillsetDir(name, tmp.env);
  await fs.mkdir(dir, { recursive: true });

  await writeFile(
    path.join(dir, "nori.json"),
    spec.rawManifest ??
      `${JSON.stringify(
        {
          name,
          version: spec.version ?? "1.0.0",
          type: "skillset",
          ...(spec.dependencies === undefined ? {} : { dependencies: spec.dependencies }),
        },
        null,
        2,
      )}\n`,
  );

  if (spec.instructions !== undefined) {
    await writeFile(path.join(dir, spec.instructionsFile ?? "AGENTS.md"), spec.instructions);
  }

  for (const [unit, files] of Object.entries(spec.inlinedSkills ?? {})) {
    await writeUnit(path.join(dir, "inlined-skills"), unit, "skill", undefined, files);
  }
  for (const [unit, entry] of Object.entries(spec.skills ?? {})) {
    await writeUnit(path.join(dir, "skills"), unit, "skill", entry.version, entry.files);
  }
  for (const [unit, body] of Object.entries(spec.inlinedSubagents ?? {})) {
    await writeUnit(path.join(dir, "inlined-subagents"), unit, "subagent", undefined, {
      "SUBAGENT.md": body,
    });
  }
  for (const [unit, entry] of Object.entries(spec.subagents ?? {})) {
    await writeUnit(path.join(dir, "subagents"), unit, "subagent", entry.version, {
      "SUBAGENT.md": entry.body,
    });
  }
  for (const [command, contents] of Object.entries(spec.commands ?? {})) {
    await writeFile(path.join(dir, "commands", `${command}.md`), contents);
  }
  if (spec.hooks !== undefined) {
    await writeFile(path.join(dir, "hooks.json"), `${JSON.stringify(spec.hooks, null, 2)}\n`);
  }
  for (const [relative, contents] of Object.entries(spec.extraFiles ?? {})) {
    await writeFile(path.join(dir, relative), contents);
  }

  return dir;
};
