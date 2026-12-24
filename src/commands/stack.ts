import path from "node:path";

import semver from "semver";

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
import { isGitUrl } from "../core/gitRemote.js";
import { prepareSources } from "../core/gitSource.js";
import { resolveRepository } from "../core/repository.js";
import { validateUnitName } from "../core/names.js";
import { nearestMatches } from "../core/suggest.js";
import { type ReadSkillsetFailureCode, type Skillset } from "../core/skillset.js";

export type StackFailureCode =
  | ReadSkillsetFailureCode
  | CompiledManifestFailureCode
  | ConfigFailureCode
  | "SOURCE_INVALID"
  | "NO_STACK"
  | "NO_AGENTS"
  | "INVALID_AGENT"
  | "STRICT_CONFLICT"
  | "COMPILE_INVALID"
  | "INVALID_VERSION";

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
  local?: boolean;
  saved?: boolean;
  prepared?: { repository: string; layers: Skillset[]; identities: CompiledManifest["layers"] };
  /**
   * The repository a newly named layer is read from, when it is not the project's own. Remembered
   * on that layer, so a refresh reads it from there again.
   */
  repository?: string;
  /** Overrides the targets for this folder only, and is remembered for later commands in it. */
  agents?: ReadonlyArray<AgentName>;
  strict?: boolean;
  /** Claim a wanted path already holding the wanted bytes, rather than refusing it. `init` only. */
  adopt?: boolean;
  /**
   * Exact releases to pin, by layer name. A pinned layer is recorded as such, and later refreshes
   * read that release again instead of the latest.
   */
  pins?: Readonly<Record<string, string>>;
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
 * run after a `layer --agent codex` in the same folder must not silently fall back to the global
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
  if (names === undefined || names.length === 0) {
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
 * Reads each layer from its own repository: the one recorded on it, the one this command named for
 * a new layer, or else the project's. A folder's first layer sets the project's repository. Layers
 * sharing a repository are read together, and the stack keeps the order it was asked for.
 */
const prepareLayers = async (
  options: StackOptions,
  names: ReadonlyArray<string>,
  previous: CompiledManifest | undefined,
  env: NodeJS.ProcessEnv,
): Promise<{ repository: string; layers: Skillset[]; identities: CompiledManifest["layers"] }> => {
  const recorded = new Map((previous?.layers ?? []).map((layer) => [layer.name, layer.repository]));
  const pins: Record<string, string> = Object.fromEntries(
    (previous?.layers ?? [])
      .filter((layer) => layer.pinned === true)
      .map((layer) => [layer.name, layer.version]),
  );
  Object.assign(pins, options.pins);
  const project =
    previous?.repository ?? options.repository ?? (await resolveRepository(previous, env));
  const sourceOf = (name: string): string =>
    recorded.has(name) ? (recorded.get(name) ?? project) : (options.repository ?? project);
  const groups = new Map<string, Array<string>>();
  for (const name of names)
    groups.set(sourceOf(name), [...(groups.get(sourceOf(name)) ?? []), name]);
  const read = new Map<string, { layer: Skillset; identity: CompiledManifest["layers"][number] }>();
  for (const [repository, group] of groups) {
    const versions = Object.fromEntries(
      group.filter((name) => pins[name] !== undefined).map((name) => [name, pins[name] as string]),
    );
    const prepared = await prepareSources(
      { repository, names: group, local: options.local, versions },
      env,
    );
    group.forEach((name, index) => {
      read.set(name, {
        layer: prepared.layers[index] as Skillset,
        identity: {
          ...(prepared.identities[index] as CompiledManifest["layers"][number]),
          ...(repository === project ? {} : { repository }),
          ...(versions[name] === undefined ? {} : { pinned: true as const }),
        },
      });
    });
  }
  return {
    repository: project,
    layers: names.map((name) => read.get(name)?.layer as Skillset),
    identities: names.map((name) => read.get(name)?.identity as CompiledManifest["layers"][number]),
  };
};

/** Validate every source before the output writer changes project files. */
export const applyStack = async (
  options: StackOptions,
  names: ReadonlyArray<string>,
  previous: CompiledManifest | undefined,
  env: NodeJS.ProcessEnv,
): Promise<StackResult> => {
  for (const name of names) {
    const invalid = validateUnitName(name);
    if (invalid.length) return failure("INVALID_NAME", invalid.join("; "), [], true);
  }
  if (names.length === 0) {
    const outcome = await applyOutputs({
      root: options.root,
      layers: [],
      agents: previous?.agents ?? [],
      files: [],
      blocks: [],
      snapshots: {},
      repository: previous?.repository,
    });
    if (!outcome.ok) return failure(outcome.code, outcome.message);
    return { ...outcome, layers: [], agents: previous?.agents ?? [], notes: [] };
  }
  const notes: string[] = [];
  const agents = await resolveAgents(options.agents, previous, env, notes);
  if (!agents.ok) return agents;
  let repository = previous?.repository;
  let layers: Skillset[] = [];
  let identities: CompiledManifest["layers"] = [];
  try {
    if (options.prepared !== undefined) {
      ({ repository, layers, identities } = options.prepared);
    } else if (options.saved === true) {
      layers = names.map((name) => {
        const snapshot = previous?.snapshots?.[name];
        if (snapshot === undefined)
          throw new Error(
            `No saved source snapshot for ${name}. Select a repository and migrate this legacy project ` +
              "before removing individual layers, or use unlayer --all for ownership-aware removal.",
          );
        return snapshot;
      });
      identities = (previous?.layers ?? []).filter((layer) => names.includes(layer.name));
    } else if (names.length > 0) {
      ({ repository, layers, identities } = await prepareLayers(options, names, previous, env));
    }
  } catch (error) {
    return failure("SOURCE_INVALID", error instanceof Error ? error.message : String(error));
  }
  const meta: MetaSkillLoad = names.length > 0 ? await loadMetaSkill(env) : { problems: [] };
  notes.push(...meta.problems);
  const compiled = compile({
    root: options.root,
    layers,
    builtin: meta.layer,
    agents: agents.agents,
    sourceDir:
      repository === undefined || isGitUrl(repository)
        ? undefined
        : path.join(repository, "skillsets"),
    strict: options.strict === true,
    inGitWorkTree: await isInGitWorkTree(options.root),
    env,
  });
  if (!compiled.ok) return failure(compiled.code, compiled.message);
  notes.push(...describeReport(compiled.report));
  const outcome = await applyOutputs({
    ...compiled.request,
    repository,
    snapshots: Object.fromEntries(layers.map((layer) => [layer.name, layer])),
    layers: identities,
    adopt: options.adopt === true,
  });
  if (!outcome.ok) return failure(outcome.code, outcome.message);
  return {
    ok: true,
    layers: identities.map((layer) => layer.name),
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

/** Adds one skillset to the end of the stack, where its instructions read last. */
export const addLayer = async (
  options: StackOptions & { name?: string },
  env: NodeJS.ProcessEnv = process.env,
): Promise<StackResult> => {
  const previous = await readPrevious(options.root);
  if (previous.status === "failed") {
    return previous.failure;
  }
  const manifest = previous.status === "ok" ? previous.manifest : undefined;

  // `name@version` selects that exact release. Only an exact version is accepted: a range or a
  // channel would be a different release on a different day, which is what a pin exists to stop.
  const at = options.name?.lastIndexOf("@") ?? -1;
  const name = at < 0 ? options.name : options.name?.slice(0, at);
  const version = at < 0 ? undefined : options.name?.slice(at + 1);
  if (version !== undefined && semver.valid(version) !== version)
    return failure(
      "INVALID_VERSION",
      `${JSON.stringify(version)} is not an exact release version like 1.2.0 or 1.3.0-rc.1`,
      [],
      true,
    );
  const current = (manifest?.layers ?? []).map((layer) => layer.name);
  // Adding one already in the stack changes nothing rather than moving it: check-then-act is a
  // race, and an agent that reruns a command should converge rather than reorder. Naming an
  // exact release re-pins it in place.
  const names = name === undefined || current.includes(name) ? current : [...current, name];
  if (names.length === 0)
    return failure(
      "NO_STACK",
      "No selected layers. Run layer <name> to select a published skillset.",
    );

  return applyStack(
    {
      ...options,
      ...(name === undefined || version === undefined
        ? {}
        : { pins: { ...options.pins, [name]: version } }),
    },
    names,
    manifest,
    env,
  );
};

/** Takes one skillset back off, deleting what only it contributed. */
export const removeLayer = async (
  options: StackOptions & { name?: string; all?: boolean },
  env: NodeJS.ProcessEnv = process.env,
): Promise<StackResult> => {
  const previous = await readPrevious(options.root);
  if (previous.status === "failed") {
    return previous.failure;
  }
  // Removing from an untouched project must not create ownership state.
  if (previous.status === "absent") {
    return untouched([`nothing has been compiled into ${options.root}`]);
  }

  const current = previous.manifest.layers.map((layer) => layer.name);
  if (options.all !== true && !current.includes(options.name ?? "")) {
    return { ...untouched(), layers: current, agents: previous.manifest.agents };
  }
  const names = options.all === true ? [] : current.filter((name) => name !== options.name);
  return applyStack({ ...options, saved: true }, names, previous.manifest, env);
};
