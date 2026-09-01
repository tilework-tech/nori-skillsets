/**
 * The verbs that mutate a folder's layer stack and recompile it.
 *
 * The stack is folder-local, recorded in the compiled manifest rather than in global config: a
 * global path table rots the moment anyone moves or copies a directory, and it is what forced the
 * v1 client to grow three separate mechanisms to stop directory-scoped operations changing the one
 * global "active skillset".
 *
 * All of them share one path — read the stack, change it, resolve every name in it, compile, apply
 * — so removal is not a separate code path from writing and the two cannot come to disagree about
 * which files nori considers its own. `clear` is this with an empty stack. `init` lives in its own
 * module because most of it is reading a project rather than changing a stack, but it finishes here
 * through `applyStack` for the same reason.
 */

import fs from "node:fs/promises";

import { AGENT_NAMES, type AgentName } from "../core/agents.js";
import { compile, describeReport } from "../core/compile.js";
import {
  loadCompiledManifest,
  type CompiledManifest,
  type CompiledManifestFailureCode,
} from "../core/compiled.js";
import { CONFIG_KEY_INFO, loadConfig, type ConfigFailureCode } from "../core/config.js";
import { isInGitWorkTree } from "../core/gitignore.js";
import { loadMetaSkill, type MetaSkillLoad } from "../core/metaSkill.js";
import { applyOutputs, type Handback, type Refusal } from "../core/output.js";
import { compiledStateDir } from "../core/paths.js";
import { nearestMatches } from "../core/suggest.js";
import { readSkillset, type ReadSkillsetFailureCode, type Skillset } from "../core/skillset.js";

export type StackFailureCode =
  | ReadSkillsetFailureCode
  | CompiledManifestFailureCode
  | ConfigFailureCode
  | "NO_STACK"
  | "NO_AGENTS"
  | "INVALID_AGENT"
  | "STRICT_CONFLICT"
  | "COMPILE_INVALID";

export type StackSuccess = {
  ok: true;
  /** The stack as it now stands, in the order it compiles in. */
  layers: Array<string>;
  agents: Array<string>;
  written: Array<string>;
  unchanged: Array<string>;
  removed: Array<string>;
  kept: Array<Handback>;
  refusals: Array<Refusal>;
  /** What the compile had to say: collisions, selections, capability gaps, damaged units. */
  notes: Array<string>;
};

export type StackFailure = {
  ok: false;
  code: StackFailureCode;
  message: string;
  suggestions: Array<string>;
  /** True when the CLI could have rejected this input before running anything. */
  usage: boolean;
};

export type StackResult = StackSuccess | StackFailure;

export type StackOptions = {
  root: string;
  /** Overrides the targets for this folder only, and is remembered for later commands in it. */
  agents?: ReadonlyArray<AgentName>;
  strict?: boolean;
  /** Claim a wanted path already holding the wanted bytes, rather than refusing it. `init` only. */
  adopt?: boolean;
};

const isAgentName = (name: string): name is AgentName =>
  (AGENT_NAMES as ReadonlyArray<string>).includes(name);

const failure = (
  code: StackFailureCode,
  message: string,
  suggestions: Array<string> = [],
  usage = false,
): StackFailure => ({ ok: false, code, message, suggestions, usage });

/**
 * The targets in force, preferring an explicit request, then the folder, then the setting.
 *
 * The folder comes before the setting so that spec §6.6's per-folder override survives: a `layer`
 * run after a `switch --agent codex` in the same folder must not silently fall back to the global
 * choice and compile for something else.
 */
export const resolveAgents = async (
  requested: ReadonlyArray<AgentName> | undefined,
  previous: CompiledManifest | undefined,
  env: NodeJS.ProcessEnv,
  notes: Array<string>,
): Promise<{ ok: true; agents: Array<AgentName> } | StackFailure> => {
  // An explicitly named target is checked rather than filtered. A compile for no targets removes
  // every file the manifest claims, so silently dropping a name nobody recognised turns one typo
  // into "deleted everything, reported success".
  if (requested !== undefined) {
    const unknown = requested.filter((name) => !isAgentName(name));
    const first = unknown[0];
    if (first !== undefined) {
      return failure(
        "INVALID_AGENT",
        `${JSON.stringify(first)} is not an agent this version can compile for. ` +
          `Choose from ${AGENT_NAMES.join(", ")}`,
        nearestMatches(first, AGENT_NAMES),
        true,
      );
    }
    return { ok: true, agents: [...requested] };
  }

  let names = previous?.agents;
  if (names === undefined) {
    const load = await loadConfig(env);
    if (!load.ok) {
      return failure(load.code, load.message);
    }
    notes.push(...load.problems);
    names = load.config.agents ?? [...CONFIG_KEY_INFO.agents.fallback];
  }

  for (const name of names) {
    if (!isAgentName(name)) {
      notes.push(`${name} is not an agent this version can compile for, so it was skipped`);
    }
  }

  // A stored list that survives the filter empty is not the same statement as a stored empty list.
  // The first is a client too old to understand its own configuration; the second is a deliberate
  // "compile for nothing", which increment 2 established as a real state.
  const known = names.filter(isAgentName);
  if (known.length === 0 && names.length > 0) {
    return failure(
      "NO_AGENTS",
      `none of the targets recorded for this folder (${names.join(", ")}) are ones this version ` +
        `can compile for. Upgrade nori-skillsets, or choose from ${AGENT_NAMES.join(", ")}`,
      [],
    );
  }
  return { ok: true, agents: known };
};

/**
 * Resolves a whole stack before compiling any of it.
 *
 * A stack is applied as a unit: compiling the half that resolved would leave the folder in a state
 * the user never asked for and cannot name.
 */
const resolveLayers = async (
  names: ReadonlyArray<string>,
  env: NodeJS.ProcessEnv,
): Promise<{ ok: true; layers: Array<Skillset> } | StackFailure> => {
  const layers: Array<Skillset> = [];
  for (const name of names) {
    const read = await readSkillset(name, env);
    if (!read.ok) {
      return failure(read.code, read.message, read.suggestions, read.code === "INVALID_NAME");
    }
    layers.push(read.skillset);
  }
  return { ok: true, layers };
};

/**
 * Brings the folder to the stack `names` describes.
 *
 * `keepStack` is what makes `clear` different from `switch` to an empty stack: the manifest goes on
 * recording the layers so that a later `switch` with no arguments puts them back, which spec §9
 * makes the contract that keeps `clear` safe to run.
 */
export const applyStack = async (
  options: StackOptions,
  names: ReadonlyArray<string>,
  previous: CompiledManifest | undefined,
  env: NodeJS.ProcessEnv,
  keepStack?: ReadonlyArray<string>,
): Promise<StackResult> => {
  const notes: Array<string> = [];

  const agents = await resolveAgents(options.agents, previous, env, notes);
  if (!agents.ok) {
    return agents;
  }

  const resolved = await resolveLayers(names, env);
  if (!resolved.ok) {
    return resolved;
  }

  // Nori's own meta-skill goes in exactly while nori is managing this folder. An empty stack is
  // `clear` and unlayering the last layer, and both have to come out through the ordinary removal
  // path rather than leaving one orphaned file claiming nori is still in charge here.
  const meta: MetaSkillLoad = names.length > 0 ? await loadMetaSkill(env) : { problems: [] };
  notes.push(...meta.problems);

  const compiled = compile({
    root: options.root,
    layers: resolved.layers,
    builtin: meta.layer,
    agents: agents.agents,
    strict: options.strict === true,
    inGitWorkTree: await isInGitWorkTree(options.root),
    env,
  });
  if (!compiled.ok) {
    return failure(compiled.code, compiled.message);
  }
  notes.push(...describeReport(compiled.report));

  // The compiler knows a layer's name and version; only the manifest knows the commit it was
  // resolved at. Rebuilding the record from the compiler alone would drop that on every recompile.
  const shaOf = new Map(
    (previous?.layers ?? [])
      .filter((layer) => layer.sha !== undefined)
      .map((layer) => [`${layer.name}@${layer.version}`, layer.sha as string]),
  );
  const recorded =
    keepStack === undefined
      ? compiled.request.layers.map((layer) => {
          const sha = shaOf.get(`${layer.name}@${layer.version}`);
          return sha === undefined ? layer : { ...layer, sha };
        })
      : (previous?.layers ?? []).filter((layer) => keepStack.includes(layer.name));

  const outcome = await applyOutputs({
    ...compiled.request,
    layers: recorded,
    adopt: options.adopt === true,
  });
  if (!outcome.ok) {
    return failure(outcome.code, outcome.message);
  }

  return {
    ok: true,
    layers: recorded.map((layer) => layer.name),
    agents: [...agents.agents],
    written: outcome.written,
    unchanged: outcome.unchanged,
    removed: outcome.removed,
    kept: outcome.kept,
    refusals: outcome.refusals,
    notes,
  };
};

/**
 * The folder's current state.
 *
 * Discriminated rather than `CompiledManifest | undefined | StackFailure`, because the manifest is
 * a loose object that preserves unknown keys — one carrying `"ok": false` would be mistaken for a
 * failure and reported with an undefined code.
 */
type Previous =
  | { status: "ok"; manifest: CompiledManifest }
  | { status: "absent" }
  | { status: "failed"; failure: StackFailure };

const readPrevious = async (root: string): Promise<Previous> => {
  const load = await loadCompiledManifest(root);
  if (load.status === "failed") {
    return { status: "failed", failure: failure(load.code, load.message) };
  }
  return load.status === "ok" ? { status: "ok", manifest: load.manifest } : { status: "absent" };
};

/** A verb that can only remove, run where there is nothing to remove. */
const untouched = (notes: Array<string> = []): StackSuccess => ({
  ok: true,
  layers: [],
  agents: [],
  written: [],
  unchanged: [],
  removed: [],
  kept: [],
  refusals: [],
  notes,
});

/**
 * Replaces the stack, or recompiles the one already recorded when given no names.
 *
 * The no-name form is what makes `clear` reversible, so a folder that has never been compiled has
 * to say it has nothing to restore rather than quietly compiling nothing.
 */
export const switchStack = async (
  options: StackOptions & { names: ReadonlyArray<string> | undefined },
  env: NodeJS.ProcessEnv = process.env,
): Promise<StackResult> => {
  const previous = await readPrevious(options.root);
  if (previous.status === "failed") {
    return previous.failure;
  }
  const manifest = previous.status === "ok" ? previous.manifest : undefined;

  const names = options.names ?? manifest?.layers.map((layer) => layer.name);
  if (names === undefined) {
    return failure(
      "NO_STACK",
      `nothing has been compiled into ${options.root}, so there is no stack to restore. ` +
        "Name a skillset to switch to",
    );
  }

  return applyStack(options, names, manifest, env);
};

/** Adds one skillset to the end of the stack, where its instructions read last. */
export const addLayer = async (
  options: StackOptions & { name: string },
  env: NodeJS.ProcessEnv = process.env,
): Promise<StackResult> => {
  const previous = await readPrevious(options.root);
  if (previous.status === "failed") {
    return previous.failure;
  }
  const manifest = previous.status === "ok" ? previous.manifest : undefined;

  const current = (manifest?.layers ?? []).map((layer) => layer.name);
  // Adding one already in the stack changes nothing rather than moving it: check-then-act is a
  // race, and an agent that reruns a command should converge rather than reorder.
  const names = current.includes(options.name) ? current : [...current, options.name];

  return applyStack(options, names, manifest, env);
};

/** Takes one skillset back off, deleting what only it contributed. */
export const removeLayer = async (
  options: StackOptions & { name: string },
  env: NodeJS.ProcessEnv = process.env,
): Promise<StackResult> => {
  const previous = await readPrevious(options.root);
  if (previous.status === "failed") {
    return previous.failure;
  }
  // A verb that can only take something away has nothing to do where nothing was ever put, and
  // writing a manifest here would turn "never compiled" into "an empty stack was chosen" — which
  // is the difference between `switch` restoring and `switch` reporting there is nothing to
  // restore.
  if (previous.status === "absent") {
    return untouched([`nothing has been compiled into ${options.root}`]);
  }

  const names = previous.manifest.layers
    .map((layer) => layer.name)
    .filter((name) => name !== options.name);

  return applyStack(options, names, previous.manifest, env);
};

/**
 * Removes the compiled output, keeping the stack that produced it.
 *
 * `purge` additionally forgets the stack. Everything else about the removal is the ordinary compile
 * path with nothing wanted, so a hand-written skill and the user's own lines in a shared file are
 * left alone by exactly the same rule that protects them during a `switch`.
 */
export const clearStack = async (
  options: Omit<StackOptions, "agents" | "strict"> & { purge?: boolean },
  env: NodeJS.ProcessEnv = process.env,
): Promise<StackResult> => {
  const purge = options.purge === true;
  const previous = await readPrevious(options.root);

  if (previous.status === "failed") {
    // Every other verb refuses a manifest it cannot read, which is right — it is the record of what
    // nori may delete. But if purge refused too, a damaged file would wedge the folder with no
    // command able to reach it. Purge drops the state and says what it could not account for.
    if (!purge) {
      return previous.failure;
    }
    await fs.rm(compiledStateDir(options.root), { recursive: true, force: true });
    return untouched([
      `${previous.failure.message}. The compiled files it described were left in place; ` +
        "the next compile will report each of them as something it did not write",
    ]);
  }
  if (previous.status === "absent") {
    return untouched([`nothing has been compiled into ${options.root}`]);
  }

  const keep = purge ? [] : previous.manifest.layers.map((layer) => layer.name);
  const result = await applyStack(options, [], previous.manifest, env, keep);

  if (result.ok && purge) {
    await fs.rm(compiledStateDir(options.root), { recursive: true, force: true });
  }
  return result;
};
