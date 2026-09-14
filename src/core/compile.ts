/**
 * Merging an ordered layer stack into one flattened, per-agent output set.
 *
 * This is spec §6. The only primitive that holds across agents is "the agent reads the current
 * folder", so layering compiles to a flat directory that looks native to each target, plus the
 * §3.4 manifest that records what was written. Nothing here touches the filesystem: a request goes
 * to {@link applyOutputs}, which is the one module that writes.
 *
 * Two rules that look like they conflict in §6.2 are reconciled by what carries a version. A skill
 * or subagent is a versioned unit, so selection is highest-wins and the losing floor is recorded;
 * a command is a bare markdown file with nothing to compare, so last-wins is the only rule
 * available. Either way the collision is reported, naming both layers rather than only the path.
 */

import path from "node:path";

import semver from "semver";

import {
  agentTargets,
  unsupportedCapabilities,
  type AgentCapability,
  type AgentName,
  type AgentTarget,
} from "./agents.js";
import type { CompiledSelection } from "./compiled.js";
import { gitignoreBlockBody, GITIGNORE_BLOCK_NAME } from "./gitignore.js";
import { validateUnitName } from "./names.js";
import { skillsetsDir } from "./paths.js";
import type { ApplyRequest, DesiredBlock, DesiredFile, DesiredMergeKey } from "./output.js";
import type { Skillset, SkillsetFile, SkillsetUnit } from "./skillset.js";
import { expandTemplate, TEMPLATE_VARIABLES, type TemplateVariable } from "./template.js";

/** One name two layers both wanted to own, and how it was settled. */
export type Collision = {
  kind: "skill" | "subagent" | "command";
  name: string;
  winner: string;
  loser: string;
  reason: "higher version" | "later layer";
};

/** What a versioned unit resolved to, with the floor every layer declared for it. */
export type Selection = {
  unit: string;
  version: string | undefined;
  floors: Record<string, string>;
};

/** Content a target has nowhere to put, counted so the report can say how much went. */
export type CapabilityGap = {
  agent: AgentName;
  capability: AgentCapability;
  count: number;
  reason: string;
  layers: Array<string>;
};

export type CompileReport = {
  collisions: Array<Collision>;
  selections: Array<Selection>;
  gaps: Array<CapabilityGap>;
  /** Everything a layer said about itself, plus every template variable that had no value. */
  problems: Array<string>;
};

export type CompileResult =
  | { ok: true; request: ApplyRequest; report: CompileReport }
  | { ok: false; code: "STRICT_CONFLICT" | "COMPILE_INVALID"; message: string };

export type CompileArgs = {
  root: string;
  sourceDir?: string;
  /** The stack, earlier layers first. Later text wins on recency. */
  layers: ReadonlyArray<Skillset>;
  /**
   * The layer the CLI contributes itself, merged below everything the user chose.
   *
   * It takes part in selection, so a skillset shipping a skill of the same name wins the ordinary
   * way and the collision is reported. It stays out of the recorded stack: `switch` with no
   * arguments restores by resolving those names from the cache, and this one has no cache entry.
   */
  builtin?: Skillset;
  agents: ReadonlyArray<AgentName>;
  /** Error on a conflict instead of resolving it, per spec §6.2. */
  strict?: boolean;
  /**
   * Whether the project sits inside a git working tree, which decides the §6.3 ignore block.
   *
   * Passed in rather than probed, because this module touches no filesystem — and because the one
   * caller that compiles already has to read the disk anyway.
   */
  inGitWorkTree?: boolean;
  env?: NodeJS.ProcessEnv;
};

type Chosen = { layer: Skillset; unit: SkillsetUnit };

/**
 * Highest-wins across layers, falling back to the later layer.
 *
 * A version present beats one absent, because a unit whose manifest could not be read cannot be
 * shown to be newer than one that can. Equal versions fall through to §6.2's stated default, so a
 * tie behaves like the unversioned case rather than being a third rule.
 */
const beats = (candidate: SkillsetUnit, incumbent: SkillsetUnit): boolean => {
  if (candidate.version === undefined) {
    return incumbent.version === undefined;
  }
  if (incumbent.version === undefined) {
    return true;
  }
  return !semver.lt(candidate.version, incumbent.version);
};

const select = (
  layers: ReadonlyArray<Skillset>,
  pick: (skillset: Skillset) => ReadonlyArray<SkillsetUnit>,
  kind: "skill" | "subagent",
  collisions: Array<Collision>,
): Map<string, Chosen> => {
  const chosen = new Map<string, Chosen>();
  for (const layer of layers) {
    for (const unit of pick(layer)) {
      const incumbent = chosen.get(unit.name);
      if (incumbent === undefined) {
        chosen.set(unit.name, { layer, unit });
        continue;
      }
      const wins = beats(unit, incumbent.unit);
      const sameVersion = unit.version === incumbent.unit.version;
      collisions.push({
        kind,
        name: unit.name,
        winner: wins ? layer.name : incumbent.layer.name,
        loser: wins ? incumbent.layer.name : layer.name,
        reason: sameVersion ? "later layer" : "higher version",
      });
      if (wins) {
        chosen.set(unit.name, { layer, unit });
      }
    }
  }
  return chosen;
};

const selectCommands = (
  layers: ReadonlyArray<Skillset>,
  collisions: Array<Collision>,
): Map<string, { layer: Skillset; file: SkillsetFile }> => {
  const chosen = new Map<string, { layer: Skillset; file: SkillsetFile }>();
  for (const layer of layers) {
    for (const file of layer.commands) {
      const incumbent = chosen.get(file.relative);
      if (incumbent !== undefined) {
        collisions.push({
          kind: "command",
          name: file.relative,
          winner: layer.name,
          loser: incumbent.layer.name,
          reason: "later layer",
        });
      }
      chosen.set(file.relative, { layer, file });
    }
  }
  return chosen;
};

/** Every floor declared for one unit, whether or not the layer declaring it materialized a copy. */
const floorsFor = (
  layers: ReadonlyArray<Skillset>,
  kind: "skills" | "subagents",
  name: string,
): Record<string, string> => {
  const floors: Record<string, string> = {};
  for (const layer of layers) {
    const floor = layer.floors[kind][name];
    if (floor !== undefined) {
      floors[layer.name] = floor;
    }
  }
  return floors;
};

/**
 * Why a target cannot hold this kind of content, or nothing when it can.
 *
 * The first answer comes from {@link unsupportedCapabilities}, which derives the gap list from the
 * agent table rather than declaring it alongside — so this cannot claim support for a capability
 * the table provides no location for. The second is the case a location alone cannot express: a
 * subagent directory that reads TOML is not a place a markdown file can go, and writing one there
 * would look installed and never be read.
 */
const gapReason = (target: AgentTarget, capability: AgentCapability): string | undefined => {
  if (unsupportedCapabilities(target).includes(capability)) {
    return `${target.displayName} has no project ${capability} directory`;
  }
  if (capability === "subagents" && target.subagentFormat !== "markdown") {
    return (
      `${target.displayName} reads ${String(target.subagentFormat)} subagents, ` +
      "which nori-skillsets cannot write"
    );
  }
  return undefined;
};

/**
 * The variables one agent can answer, as absolute paths.
 *
 * Absolute because a skillset's prose is read by an agent whose working directory is not
 * guaranteed, and because that is what the v1 client produced and what published skillsets were
 * written against. A capability the agent has no location for is left absent rather than pointed
 * at a plausible directory it never opens.
 */
const variablesFor = (
  root: string,
  target: AgentTarget,
  env: NodeJS.ProcessEnv,
  sourceDir?: string,
): Partial<Record<TemplateVariable, string>> => {
  const at = (relative: string | null): string | undefined =>
    relative === null ? undefined : path.join(root, relative);
  return {
    ...(at(target.skillsDir) === undefined ? {} : { skills_dir: at(target.skillsDir) }),
    ...(at(target.subagentsDir) === undefined ? {} : { subagents_dir: at(target.subagentsDir) }),
    ...(at(target.commandsDir) === undefined ? {} : { commands_dir: at(target.commandsDir) }),
    project_dir: root,
    skillsets_dir: sourceDir ?? skillsetsDir(env),
  };
};

/**
 * The variables a *shared* file can answer.
 *
 * A value only survives when every reader of the file agrees on it. Codex and Cursor share a root
 * `AGENTS.md` but not a skills directory, so there is no honest single answer for `skills_dir`
 * there, and picking one reader's value would put a path in front of an agent that cannot use it.
 */
const sharedVariables = (
  perAgent: ReadonlyArray<Partial<Record<TemplateVariable, string>>>,
): Partial<Record<TemplateVariable, string>> => {
  const shared: Partial<Record<TemplateVariable, string>> = {};
  for (const variable of TEMPLATE_VARIABLES) {
    const values = new Set(perAgent.map((one) => one[variable]));
    const only = [...values][0];
    if (values.size === 1 && only !== undefined) {
      shared[variable] = only;
    }
  }
  return shared;
};

/** A file several agents may want at the same path, merged so each path is asked for once. */
type PendingFile = {
  path: string;
  layer: string;
  /** Whether this came from the layer nori-skillsets contributes itself, which has no cache entry. */
  builtin: boolean;
  source: string;
  agents: Set<AgentName>;
  variables: Array<Partial<Record<TemplateVariable, string>>>;
};

const posix = (...parts: Array<string>): string => parts.join("/");

/**
 * Compiles a stack into the output set for every configured agent.
 *
 * Output is grouped by path before anything is expanded, so a file two agents both read is
 * produced once, for both of them. That is not a nicety: two blocks carrying the same layer name in
 * one file is a state the block engine refuses outright, and Codex and Cursor share `AGENTS.md`.
 */
export const compile = (args: CompileArgs): CompileResult => {
  const { root, layers, agents } = args;
  const env = args.env ?? process.env;

  const seenLayers = new Set<string>(args.builtin === undefined ? [] : [args.builtin.name]);
  for (const layer of layers) {
    const problems = validateUnitName(layer.name);
    if (problems.length > 0) {
      return {
        ok: false,
        code: "COMPILE_INVALID",
        message: `${JSON.stringify(layer.name)} cannot be a layer name: ${problems.join("; ")}`,
      };
    }
    if (seenLayers.has(layer.name)) {
      return {
        ok: false,
        code: "COMPILE_INVALID",
        message: `${JSON.stringify(layer.name)} is in the stack more than once`,
      };
    }
    seenLayers.add(layer.name);
  }

  // The built-in goes first, so the last-wins tie-break hands any name it shares to the user.
  const stack = args.builtin === undefined ? layers : [args.builtin, ...layers];

  const collisions: Array<Collision> = [];
  const skills = select(stack, (layer) => layer.skills, "skill", collisions);
  const subagents = select(stack, (layer) => layer.subagents, "subagent", collisions);
  const commands = selectCommands(stack, collisions);

  // A collision with the built-in is exempt from `--strict`, which exists so a user can refuse to
  // let nori-skillsets choose between layers *they* assembled. This one is always settled the same way and
  // needs no decision from anybody, so failing here would make a skillset that deliberately
  // overrides the meta-skill impossible to compile at all under `--strict`.
  const chosen = collisions.filter(
    (one) => one.winner !== args.builtin?.name && one.loser !== args.builtin?.name,
  );
  if (args.strict === true && chosen.length > 0) {
    const named = chosen
      .map((one) => `${one.kind} "${one.name}" (${one.winner} and ${one.loser})`)
      .join(", ");
    return {
      ok: false,
      code: "STRICT_CONFLICT",
      message:
        `--strict refuses to choose between layers: ${named}. Remove one of them from the stack, ` +
        "or compile without --strict to take the highest version and be told what lost",
    };
  }

  const problems: Array<string> = [];
  for (const layer of stack) {
    for (const problem of layer.problems) {
      problems.push(`${layer.name}: ${problem}`);
    }
  }
  // Said once, not once per target: what a subagent ships is a property of the unit. No target
  // reads a directory of subagent files, so anything beside the entry file is dropped.
  for (const [name, { layer, unit }] of subagents) {
    for (const extra of unit.files) {
      if (extra.relative !== "SUBAGENT.md") {
        problems.push(
          `${layer.name}: subagent "${name}" ships ${extra.relative}, which no target reads`,
        );
      }
    }
  }

  const targets = agents
    .map((name) => agentTargets().find((target) => target.name === name))
    .filter((target): target is AgentTarget => target !== undefined);

  const gaps: Array<CapabilityGap> = [];
  const noteGap = (
    target: AgentTarget,
    capability: AgentCapability,
    contributors: ReadonlyArray<string>,
    reason: string,
  ): void => {
    if (contributors.length > 0) {
      gaps.push({
        agent: target.name,
        capability,
        count: contributors.length,
        reason,
        layers: [...new Set(contributors)].sort(),
      });
    }
  };

  /** Which layers supplied the content a target is about to be told it cannot hold. */
  const contributorsOf = (chosen: ReadonlyMap<string, { layer: Skillset }>): Array<string> =>
    [...chosen.values()].map((one) => one.layer.name);

  const pendingFiles = new Map<string, PendingFile>();
  const want = (file: string, layer: string, source: string, target: AgentTarget): void => {
    const existing = pendingFiles.get(file);
    if (existing === undefined) {
      pendingFiles.set(file, {
        path: file,
        layer,
        builtin: layer === args.builtin?.name,
        source,
        agents: new Set([target.name]),
        variables: [variablesFor(root, target, env, args.sourceDir)],
      });
      return;
    }
    if (existing.source !== source) {
      problems.push(
        `${file} is wanted with different contents by more than one target, so the first won`,
      );
      return;
    }
    existing.agents.add(target.name);
    existing.variables.push(variablesFor(root, target, env, args.sourceDir));
  };

  // A gap is reported only for content that exists, so a target is never told it lost something no
  // layer was carrying. The second half of each condition is what the type system needs to see;
  // `gapReason` is what decides.
  for (const target of targets) {
    const skillsGap = gapReason(target, "skills");
    if (skillsGap !== undefined || target.skillsDir === null) {
      noteGap(target, "skills", contributorsOf(skills), skillsGap ?? "");
    } else {
      for (const [name, { layer, unit }] of skills) {
        for (const file of unit.files) {
          want(posix(target.skillsDir, name, file.relative), layer.name, file.contents, target);
        }
      }
    }

    const subagentGap = gapReason(target, "subagents");
    if (subagentGap !== undefined || target.subagentsDir === null) {
      noteGap(target, "subagents", contributorsOf(subagents), subagentGap ?? "");
    } else {
      for (const [name, { layer, unit }] of subagents) {
        const entry = unit.files.find((file) => file.relative === "SUBAGENT.md") as SkillsetFile;
        want(posix(target.subagentsDir, `${name}.md`), layer.name, entry.contents, target);
      }
    }

    const commandGap = gapReason(target, "commands");
    if (commandGap !== undefined || target.commandsDir === null) {
      noteGap(target, "commands", contributorsOf(commands), commandGap ?? "");
    } else {
      for (const [relative, { layer, file }] of commands) {
        want(posix(target.commandsDir, relative), layer.name, file.contents, target);
      }
    }
  }

  // Hooks: last-wins across the layer stack.
  let selectedHooks: { layer: Skillset; hooks: Record<string, unknown> } | undefined;
  for (const layer of stack) {
    if (layer.hooks !== undefined) {
      selectedHooks = { layer, hooks: layer.hooks };
    }
  }

  const mergeKeys: Array<DesiredMergeKey> = [];
  if (selectedHooks !== undefined) {
    for (const target of targets) {
      const hooksGap = gapReason(target, "hooks");
      if (hooksGap !== undefined || target.hooksFile === null) {
        noteGap(target, "hooks", [selectedHooks.layer.name], hooksGap ?? "");
      } else if (target.hooksFile === target.statuslineFile) {
        mergeKeys.push({
          path: target.hooksFile,
          key: "hooks",
          value: selectedHooks.hooks,
          layer: selectedHooks.layer.name,
        });
      } else {
        want(
          target.hooksFile,
          selectedHooks.layer.name,
          `${JSON.stringify(selectedHooks.hooks, null, 2)}\n`,
          target,
        );
      }
    }
  }

  const files: Array<DesiredFile> = [];
  for (const pending of [...pendingFiles.values()].sort((left, right) =>
    left.path.localeCompare(right.path),
  )) {
    const expanded = expandTemplate({
      text: pending.source,
      audience: pending.agents,
      variables: sharedVariables(pending.variables),
    });
    for (const problem of expanded.problems) {
      problems.push(`${pending.path}: ${problem}`);
    }
    files.push({
      path: pending.path,
      contents: expanded.text,
      layer: pending.layer,
      ...(pending.builtin ? { builtin: true } : {}),
    });
  }

  // One block per (file, layer), never one per agent: a file with several readers still holds one
  // copy of each layer's text.
  const blocks: Array<DesiredBlock> = [];
  const byInstructionFile = new Map<string, Array<AgentTarget>>();
  for (const target of targets) {
    byInstructionFile.set(target.instructionFile, [
      ...(byInstructionFile.get(target.instructionFile) ?? []),
      target,
    ]);
  }
  for (const [file, readers] of byInstructionFile) {
    const audience = new Set(readers.map((target) => target.name));
    const variables = sharedVariables(
      readers.map((target) => variablesFor(root, target, env, args.sourceDir)),
    );
    for (const layer of stack) {
      if (layer.instructions === undefined) {
        continue;
      }
      const expanded = expandTemplate({ text: layer.instructions, audience, variables });
      for (const problem of expanded.problems) {
        problems.push(`${file} (${layer.name}): ${problem}`);
      }
      blocks.push({
        path: file,
        style: "html",
        layer: layer.name,
        // The sentinel already names the layer, so the version is the only thing a reader cannot
        // otherwise get without opening the manifest.
        body: `<!-- nori-skillsets: ${layer.name}@${layer.manifest.version} -->\n${expanded.text}`,
      });
    }
  }

  // Spec §6.3: nori-skillsets ignores what it owns outright, and never a file it merely holds a block in —
  // ignoring CLAUDE.md because nori-skillsets writes part of it would take the user's own text out of their
  // repository. `.nori/` is absent too: it already ignores itself from the inside.
  if (files.length > 0) {
    if (args.inGitWorkTree === true) {
      blocks.push({
        path: ".gitignore",
        style: "hash",
        layer: GITIGNORE_BLOCK_NAME,
        body: gitignoreBlockBody(files.map((file) => file.path)),
      });
    } else {
      problems.push(
        `${root} is not inside a git working tree, so the compiled output was not added to a ` +
          ".gitignore",
      );
    }
  }

  const selections: Array<Selection> = [];
  const selected: Record<string, CompiledSelection> = {};
  for (const [kind, chosen] of [
    ["skills", skills],
    ["subagents", subagents],
  ] as const) {
    for (const [name, { unit }] of chosen) {
      const floors = floorsFor(stack, kind, name);
      selected[`${kind}/${name}`] = {
        ...(unit.version === undefined ? {} : { version: unit.version }),
        floors,
      };
      const contested =
        Object.keys(floors).length > 1 ||
        collisions.some((one) => one.name === name && one.kind === kind.slice(0, -1));
      if (contested) {
        selections.push({ unit: `${kind}/${name}`, version: unit.version, floors });
      }
    }
  }

  return {
    ok: true,
    request: {
      root,
      layers: layers.map((layer) => ({ name: layer.name, version: layer.manifest.version })),
      agents: [...agents],
      files,
      blocks,
      ...(mergeKeys.length > 0 ? { mergeKeys } : {}),
      selected,
    },
    report: { collisions, selections, gaps, problems },
  };
};

/**
 * The report as a reader is shown it.
 *
 * The shape follows `@babel/preset-env --debug`: each item is annotated with what caused it, and a
 * target that dropped nothing produces no line at all rather than an empty section. A collision
 * names *both* layers — Kustomize names only the colliding resource, which is why every report of
 * it is somebody grepping for the second contributor.
 */
export const describeReport = (report: CompileReport): Array<string> => {
  const lines: Array<string> = [];

  for (const collision of report.collisions) {
    lines.push(
      `${collision.kind} "${collision.name}" is in both ${collision.loser} and ` +
        `${collision.winner}; ${collision.winner} wins (${collision.reason})`,
    );
  }

  for (const selection of report.selections) {
    const asked = Object.entries(selection.floors)
      .map(([layer, floor]) => `${layer} asked for ${floor}`)
      .join(", ");
    lines.push(
      `selected ${selection.unit} ${selection.version ?? "(no version)"}` +
        (asked === "" ? "" : ` — ${asked}`),
    );
  }

  for (const gap of report.gaps) {
    lines.push(
      `${gap.agent}: ${gap.count} ${gap.capability.replace(/s$/, "")}` +
        `${gap.count === 1 ? "" : "s"} dropped (${gap.reason}), from ${gap.layers.join(", ")}`,
    );
  }

  return [...lines, ...report.problems];
};
