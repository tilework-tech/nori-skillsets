/**
 * `init` — adopting the agent configuration a folder already has, per spec §9.
 *
 * Two halves. The first reads the project into a cache entry, which is `src/core/adopt.ts`. The
 * second compiles that entry straight back into the folder it came from, which is the ordinary
 * stack path, so `init` is a `layer` with an adoption in front of it.
 *
 * The compile is not optional, and the reason is worth stating because leaving it out looks safer.
 * The writer refuses any path that exists with no claim in the manifest — that rule is the whole of
 * spec §6.3's "nori deletes only files its manifest says nori wrote". So an `init` that only wrote
 * the cache entry would leave every adopted file sitting exactly where the next `switch` wants to
 * write, unclaimed, and the user's first compile would refuse all of it with no way forward. Spec
 * §6.7 lists `init` as a recompile trigger for this reason.
 *
 * What that costs, and how it is paid:
 *
 * - **Files** are claimed where they lie, by `ApplyRequest.adopt`, which takes the claim only where
 *   the bytes on disk already are the bytes nori was going to write. No file is rewritten.
 * - **Instruction prose** cannot be claimed in place, because the compile puts it back inside
 *   managed sentinels with a provenance header, so the text differs. It is *moved* instead: the
 *   file is emptied and the same run splices the same prose back into the same file. The cache
 *   entry is written first, so the text is durable before anything is removed.
 *
 * `init` adds itself to the stack rather than replacing it. A folder nori already manages holds its
 * earlier layers' content, and only what nori does *not* own is adoptable — so replacing the stack
 * would delete the rest, which is a change nobody asked for.
 */

import fs from "node:fs/promises";
import path from "node:path";

import { applyStack, resolveAgents, type StackFailure, type StackSuccess } from "./stack.js";
import { readProjectConfig, type ProjectConfig } from "../core/adopt.js";
import { findAgent, type AgentName, type AgentTarget } from "../core/agents.js";
import { loadCompiledManifest, type CompiledManifestFailureCode } from "../core/compiled.js";
import { writeJsonAtomic, writeTextAtomic } from "../core/fsutil.js";
import { ownedFromGitignore } from "../core/gitignore.js";
import { parseManifest } from "../core/manifest.js";
import { validateUnitName } from "../core/names.js";
import { skillsetDir } from "../core/paths.js";
import { DEFAULT_VERSION } from "./new.js";

export type InitFailureCode =
  | CompiledManifestFailureCode
  | StackFailure["code"]
  | "INVALID_NAME"
  | "INVALID_MANIFEST"
  | "ALREADY_EXISTS"
  | "NOTHING_TO_ADOPT";

export type InitFailure = Omit<StackFailure, "code"> & { code: InitFailureCode };

/** What was taken out of the folder, alongside everything the compile that followed reported. */
export type AdoptionReport = {
  instructions: boolean;
  skills: Array<string>;
  subagents: Array<string>;
  commands: Array<string>;
};

export type InitSuccess = StackSuccess & {
  name: string;
  dir: string;
  adopted: AdoptionReport;
};

export type InitResult = InitSuccess | InitFailure;

export type InitOptions = {
  root: string;
  name: string;
  agents?: ReadonlyArray<AgentName>;
};

const failure = (
  code: InitFailureCode,
  message: string,
  suggestions: Array<string> = [],
  usage = false,
): InitFailure => ({ ok: false, code, message, suggestions, usage });

/**
 * Every path in this folder that nori already accounts for.
 *
 * The manifest is the authority. The ignore block is read as well because it is the only record
 * that survives a fresh clone of a repository whose compiled files were force-added: the manifest
 * lives under `.nori/`, which is not committed, while `.gitignore` is. Without it, a second `init`
 * in that folder would copy nori's own output into the new skillset.
 */
const ownedPaths = async (
  root: string,
  claimed: ReadonlyArray<{ path: string; block?: string }>,
): Promise<Set<string>> => {
  const owned = new Set(
    claimed.filter((record) => record.block === undefined).map((record) => record.path),
  );
  const ignore = await fs.readFile(path.join(root, ".gitignore"), "utf8").catch(() => undefined);
  if (ignore !== undefined) {
    for (const relative of ownedFromGitignore(ignore)) {
      owned.add(relative);
    }
  }
  return owned;
};

/** Writes the adopted material into a new cache entry, or reports the name being taken. */
const writeCacheEntry = async (
  dir: string,
  name: string,
  config: ProjectConfig,
): Promise<InitFailure | undefined> => {
  const manifest = { name, version: DEFAULT_VERSION, type: "skillset" as const };
  const parsed = parseManifest(manifest);
  if (!parsed.ok) {
    return failure("INVALID_MANIFEST", parsed.message);
  }

  // A non-recursive mkdir is the guarantee: the OS reports EEXIST atomically, so two concurrent
  // creations cannot both believe the name was free. It has to happen before the project is
  // touched, or a name that turns out to be taken would already have emptied an instruction file.
  await fs.mkdir(path.dirname(dir), { recursive: true });
  try {
    await fs.mkdir(dir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EEXIST") {
      throw err;
    }
    return failure(
      "ALREADY_EXISTS",
      `${dir} already exists; pick a different name or remove it first`,
    );
  }

  await writeJsonAtomic(path.join(dir, "nori.json"), manifest);

  // An instruction file is written only when there is prose for it. An empty one is not harmless:
  // it compiles to an empty managed block, which then sits in the user's file for ever saying
  // nothing.
  if (config.instructions !== undefined) {
    await writeTextAtomic(path.join(dir, "AGENTS.md"), `${config.instructions}\n`);
  }

  const trees: Array<
    [string, Array<{ name: string; files: Array<{ relative: string; contents: string }> }>]
  > = [
    ["inlined-skills", config.skills],
    ["inlined-subagents", config.subagents],
  ];
  for (const [tree, units] of trees) {
    for (const unit of units) {
      for (const file of unit.files) {
        const target = path.join(dir, tree, unit.name, ...file.relative.split("/"));
        await fs.mkdir(path.dirname(target), { recursive: true });
        await writeTextAtomic(target, file.contents);
      }
    }
  }
  for (const file of config.commands) {
    const target = path.join(dir, "commands", ...file.relative.split("/"));
    await fs.mkdir(path.dirname(target), { recursive: true });
    await writeTextAtomic(target, file.contents);
  }

  return undefined;
};

export const initProject = async (
  options: InitOptions,
  env: NodeJS.ProcessEnv = process.env,
): Promise<InitResult> => {
  const nameProblems = validateUnitName(options.name);
  if (nameProblems.length > 0) {
    return failure("INVALID_NAME", nameProblems.join("\n"), [], true);
  }

  const load = await loadCompiledManifest(options.root);
  if (load.status === "failed") {
    // The manifest is the record of what nori owns here, and adopting without it would take nori's
    // own output back into a new skillset. Every other verb refuses one it cannot read; so does
    // this, and for a stronger reason.
    return failure(load.code, load.message);
  }
  const previous = load.status === "ok" ? load.manifest : undefined;

  const notes: Array<string> = [];
  const agents = await resolveAgents(options.agents, previous, env, notes);
  if (!agents.ok) {
    return agents;
  }

  const targets = agents.agents.map((name) => findAgent(name) as AgentTarget);
  const config = await readProjectConfig({
    root: options.root,
    targets,
    owned: await ownedPaths(options.root, previous?.files ?? []),
  });

  const adopted: AdoptionReport = {
    instructions: config.instructions !== undefined,
    skills: config.skills.map((unit) => unit.name),
    subagents: config.subagents.map((unit) => unit.name),
    commands: config.commands.map((file) => file.relative),
  };

  const took =
    adopted.instructions ||
    adopted.skills.length + adopted.subagents.length + adopted.commands.length > 0;
  if (!took) {
    return failure(
      "NOTHING_TO_ADOPT",
      `nothing in ${options.root} is configuration nori can adopt. It looked in ` +
        `${config.sources.join(", ")}. Run \`new\` to start a skillset from scratch instead`,
    );
  }

  const dir = skillsetDir(options.name, env);
  const refused = await writeCacheEntry(dir, options.name, config);
  if (refused !== undefined) {
    return refused;
  }

  // Only now, with the prose durable in the cache, is it taken out of the project. The compile
  // below puts it straight back, inside nori's sentinels.
  for (const file of config.instructionFiles) {
    await writeTextAtomic(path.join(options.root, file), "");
  }

  const stack = (previous?.layers ?? []).map((layer) => layer.name);
  const result = await applyStack(
    { root: options.root, agents: agents.agents, adopt: true },
    stack.includes(options.name) ? stack : [...stack, options.name],
    previous,
    env,
  );
  if (!result.ok) {
    return result;
  }

  return {
    ...result,
    name: options.name,
    dir,
    adopted,
    notes: [...notes, ...config.problems, ...result.notes],
  };
};
