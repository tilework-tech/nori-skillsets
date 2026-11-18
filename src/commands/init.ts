/**
 * `init` — adopting the agent configuration a folder already has, per spec §9.
 *
 * Two halves. The first reads the project into a cache entry, which is `src/core/adopt.ts`. The
 * second compiles that entry straight back into the folder it came from, which is the ordinary
 * stack path, so `init` is a `layer` with an adoption in front of it.
 *
 * The compile is not optional, and the reason is worth stating because leaving it out looks safer.
 * The writer refuses any path that exists with no claim in the manifest — that rule is the whole of
 * spec §6.3's "nori-skillsets deletes only files its manifest says nori-skillsets wrote". So an `init` that only wrote
 * the cache entry would leave every adopted file sitting exactly where the next `switch` wants to
 * write, unclaimed, and the user's first compile would refuse all of it with no way forward. Spec
 * §6.7 lists `init` as a recompile trigger for this reason.
 *
 * What that costs, and how it is paid:
 *
 * - **Files** are claimed where they lie, by `ApplyRequest.adopt`, which takes the claim only where
 *   the content on disk already matches what nori-skillsets was going to write. No file is rewritten.
 * - **Instruction prose** cannot be claimed in place, because the compile puts it back inside
 *   managed sentinels with a provenance header, so the text differs. It is *moved* instead: the
 *   file is emptied and the same run splices the same prose back into the same file.
 *
 * The move is the one destructive act here, and it is conditional on the compile actually taking
 * the prose back. It may not: a body the block engine refuses — an unclosed code fence is enough —
 * or a file it cannot write, would otherwise leave the user's rules nowhere but a cache directory
 * they were never told about, with the run reporting success. So the original text is remembered,
 * and anything the compile did not write or leave unchanged goes back exactly as it was.
 *
 * `init` adds itself to the stack rather than replacing it. A folder nori-skillsets already manages holds its
 * earlier layers' content, and only what nori-skillsets does *not* own is adoptable — so replacing the stack
 * would delete the rest, which is a change nobody asked for.
 */

import fs from "node:fs/promises";
import path from "node:path";

import { applyStack, resolveAgents, type StackFailure, type StackSuccess } from "./stack.js";
import { readProjectConfig, type AdoptedCollision, type ProjectConfig } from "../core/adopt.js";
import { findAgent, scopeOf, type AgentName, type AgentTarget } from "../core/agents.js";
import {
  collisionKey,
  MAX_EXCERPT,
  requestAssistance,
  type AssistEngine,
  type AssistOutcome,
  type AssistQuestion,
} from "../core/assist.js";
import { loadCompiledManifest, type CompiledManifestFailureCode } from "../core/compiled.js";
import { writeJsonAtomic, writeTextAtomic } from "../core/fsutil.js";
import { ownedFromGitignore } from "../core/gitignore.js";
import { parseManifest } from "../core/manifest.js";
import { META_SKILL_NAME } from "../core/metaSkill.js";
import { validateUnitName } from "../core/names.js";
import { staysInsideProject } from "../core/paths.js";
import { resolveRepository } from "../core/repository.js";
import { isGitUrl } from "../core/gitRemote.js";
import { prepareSources } from "../core/gitSource.js";
const DEFAULT_VERSION = "1.0.0";

export type InitFailureCode =
  | CompiledManifestFailureCode
  | StackFailure["code"]
  | "INVALID_NAME"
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
  assist?: AssistOutcome;
};

export type InitResult = InitSuccess | InitFailure;

export type InitOptions = {
  root: string;
  name?: string;
  agents?: ReadonlyArray<AgentName>;
  assist?: AssistEngine;
};

const failure = (
  code: InitFailureCode,
  message: string,
  suggestions: Array<string> = [],
  usage = false,
): InitFailure => ({ ok: false, code, message, suggestions, usage });

/**
 * Every path in this folder that nori-skillsets already accounts for.
 *
 * The manifest is the authority. The ignore block is read as well because it is the only record
 * that survives a fresh clone of a repository whose compiled files were force-added: the manifest
 * lives under `.nori/`, which is not committed, while `.gitignore` is. Without it, a second `init`
 * in that folder would copy nori-skillsets' own output into the new skillset.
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
  description: string | undefined,
): Promise<InitFailure | undefined> => {
  const manifest: Record<string, unknown> = {
    name,
    version: DEFAULT_VERSION,
    type: "skillset" as const,
  };
  if (description !== undefined) {
    manifest.description = description;
  }
  const parsed = parseManifest(manifest);
  if (!parsed.ok) {
    throw new Error(`nori-skillsets built a manifest it cannot read back: ${parsed.message}`);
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
    ["skills", config.skills],
    ["agents", config.subagents],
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

/**
 * Empties the instruction files whose prose was adopted, remembering what each held.
 *
 * The caller puts back anything the compile that follows does not take. Emptying one file and then
 * failing on the next would otherwise lose the first, so a failure here restores what it has
 * already done before letting the error out.
 */
const moveInstructionsOut = async (
  root: string,
  files: ReadonlyArray<string>,
): Promise<Array<{ file: string; original: string }>> => {
  const moved: Array<{ file: string; original: string }> = [];
  try {
    for (const file of files) {
      const absolute = path.join(root, file);
      moved.push({ file, original: await fs.readFile(absolute, "utf8") });
      await writeTextAtomic(absolute, "");
    }
  } catch (err) {
    for (const one of moved) {
      await writeTextAtomic(path.join(root, one.file), one.original);
    }
    throw err;
  }
  return moved;
};

/**
 * Builds an excerpt of a collision contender's files for the agent prompt.
 */
const contenderExcerpt = (contender: AdoptedCollision["contenders"][number]): string =>
  contender.unit.files.map((file) => file.contents.slice(0, MAX_EXCERPT)).join("\n");

/**
 * Applies the agent's collision choices to the project config, replacing the first-seen copy with
 * the chosen contender's unit.
 */
const applyCollisionChoices = (
  config: ProjectConfig,
  keep: Record<string, number>,
): ProjectConfig => {
  if (Object.keys(keep).length === 0) {
    return config;
  }

  const replace = (
    kind: AdoptedCollision["kind"],
    units: ProjectConfig["skills"],
  ): ProjectConfig["skills"] =>
    units.map((unit) => {
      const key = collisionKey(kind, unit.name);
      const index = keep[key];
      if (index === undefined) {
        return unit;
      }
      const collision = config.collisions.find((c) => collisionKey(c.kind, c.name) === key);
      return collision?.contenders[index]?.unit ?? unit;
    });

  return {
    ...config,
    skills: replace("skill", config.skills),
    subagents: replace("subagent", config.subagents),
    commands: config.commands.map((file) => {
      const key = collisionKey("command", file.relative);
      const index = keep[key];
      if (index === undefined) {
        return file;
      }
      const collision = config.collisions.find((c) => collisionKey(c.kind, c.name) === key);
      const chosen = collision?.contenders[index]?.unit;
      return chosen?.files[0] ?? file;
    }),
  };
};

export const initProject = async (
  options: InitOptions,
  env: NodeJS.ProcessEnv = process.env,
): Promise<InitResult> => {
  if (options.name !== undefined) {
    const nameProblems = validateUnitName(options.name);
    if (nameProblems.length > 0) {
      return failure("INVALID_NAME", nameProblems.join("\n"), [], true);
    }
  } else if (options.assist === undefined) {
    return failure(
      "INVALID_NAME",
      "a name is required when --assist is not given, because there is nothing to infer one from",
      [],
      true,
    );
  }

  const load = await loadCompiledManifest(options.root);
  if (load.status === "failed") {
    return failure(load.code, load.message);
  }
  const previous = load.status === "ok" ? load.manifest : undefined;

  const notes: Array<string> = [];
  const agents = await resolveAgents(options.agents, previous, env, notes);
  if (!agents.ok) {
    return agents;
  }

  const targets = agents.agents.map(
    (name) => findAgent(name, scopeOf(options.root, env)) as AgentTarget,
  );
  for (const target of targets) {
    for (const relative of [
      target.instructionFile,
      target.skillsDir,
      target.subagentsDir,
      target.commandsDir,
    ]) {
      if (
        relative !== null &&
        !(await staysInsideProject(options.root, path.join(options.root, relative)))
      )
        return failure(
          "SOURCE_INVALID",
          `Refusing adoption through a path outside the project: ${relative}`,
        );
    }
  }
  const read = await readProjectConfig({
    root: options.root,
    targets,
    owned: await ownedPaths(options.root, previous?.files ?? []),
  });

  const takenFromNori = read.skills.some((unit) => unit.name === META_SKILL_NAME);
  let config: ProjectConfig = takenFromNori
    ? { ...read, skills: read.skills.filter((unit) => unit.name !== META_SKILL_NAME) }
    : read;
  if (takenFromNori) {
    config.problems.push(
      `${META_SKILL_NAME} is bundled with the CLI rather than configuration you wrote, so it was ` +
        "not adopted",
    );
  }

  let assistOutcome: AssistOutcome | undefined;
  let name = options.name;
  let description: string | undefined;

  if (options.assist !== undefined) {
    const question: AssistQuestion = {
      wantsName: name === undefined,
      wantsDescription: true,
      units: [
        ...config.skills.map((unit) => `skill ${unit.name}`),
        ...config.subagents.map((unit) => `subagent ${unit.name}`),
        ...config.commands.map((file) => `command ${file.relative}`),
      ],
      instructions: config.instructions,
      collisions: config.collisions.map((c) => ({
        kind: c.kind,
        name: c.name,
        contenders: c.contenders.map((one) => ({
          from: one.from,
          excerpt: contenderExcerpt(one),
        })),
      })),
    };

    assistOutcome = await requestAssistance(question, {
      engine: options.assist,
      cwd: options.root,
      env,
    });

    if (name === undefined) {
      name = assistOutcome.answer.name;
    }
    description = assistOutcome.answer.description;
    config = applyCollisionChoices(config, assistOutcome.answer.keep);
    notes.push(...assistOutcome.notes);
  }

  if (name === undefined) {
    return failure(
      "INVALID_NAME",
      "no name was given and the agent could not supply one; pass a name on the command line",
      [],
      true,
    );
  }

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
      `nothing in ${options.root} is configuration nori-skillsets can adopt. It looked in ` +
        `${config.sources.join(", ")}. Create skillsets/<name>/nori.json and AGENTS.md in your configured repository to start from scratch` +
        config.problems.map((problem) => `\n  ${problem}`).join(""),
    );
  }

  let repository: string;
  try {
    repository = await resolveRepository(previous, env);
  } catch (error) {
    return failure("SOURCE_INVALID", error instanceof Error ? error.message : String(error));
  }
  if (isGitUrl(repository))
    return failure(
      "SOURCE_INVALID",
      `init writes the new skillset into a checkout, and the repository is the Git URL ${repository}. ` +
        "Clone it and set repository to the checkout path, then run init again.",
    );
  const sourceRoot = path.join(repository, "skillsets");
  // A symlinked source parent must never redirect adoption outside the checkout.
  const parent = await fs.lstat(sourceRoot).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
  if (parent?.isSymbolicLink())
    return failure("SOURCE_INVALID", "Refusing a symlinked skillsets source directory");
  const dir = path.join(sourceRoot, name);
  const refused = await writeCacheEntry(dir, name, config, description);
  if (refused !== undefined) {
    return refused;
  }

  let prepared: Awaited<ReturnType<typeof prepareSources>>;
  try {
    prepared = await prepareSources({ repository, names: [name], local: true }, env);
    for (const layer of previous?.layers ?? []) {
      if (previous?.snapshots?.[layer.name] === undefined)
        throw new Error(
          `No saved source for ${layer.name}; migrate the existing stack before adopting another layer`,
        );
    }
  } catch (error) {
    await fs.rm(dir, { recursive: true, force: true });
    return failure("SOURCE_INVALID", error instanceof Error ? error.message : String(error));
  }
  const stack = (previous?.layers ?? []).map((layer) => layer.name);
  const moved = await moveInstructionsOut(options.root, config.instructionFiles);
  let result: Awaited<ReturnType<typeof applyStack>>;
  try {
    result = await applyStack(
      {
        root: options.root,
        agents: agents.agents,
        adopt: true,
        prepared: {
          repository,
          layers: [...stack.map((layer) => previous!.snapshots![layer]!), ...prepared.layers],
          identities: [...(previous?.layers ?? []), ...prepared.identities],
        },
      },
      [...stack, name],
      previous,
      env,
    );
  } catch (error) {
    for (const one of moved) await writeTextAtomic(path.join(options.root, one.file), one.original);
    throw error;
  }

  const applied = result.ok ? new Set([...result.written, ...result.unchanged]) : new Set<string>();
  for (const one of moved) {
    if (!applied.has(one.file)) {
      await writeTextAtomic(path.join(options.root, one.file), one.original);
    }
  }

  if (!result.ok) {
    await fs.rm(dir, { recursive: true, force: true });
    return result;
  }

  return {
    ...result,
    name,
    dir,
    adopted,
    assist: assistOutcome,
    notes: [...notes, ...config.problems, ...result.notes],
  };
};
