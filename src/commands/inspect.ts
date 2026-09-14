/**
 * The two verbs that look at a folder and change nothing in it.
 *
 * Spec §9 asks for `status` and for `explain <path>`, which "answers which layer owns this file".
 * Both are views over the compiled manifest the stack verbs already write, so neither reads the
 * cache, recompiles, or creates state — a read-only verb that wrote a manifest would turn "never
 * compiled here" into "an empty stack was chosen", which is the answer `switch` with no arguments
 * depends on.
 *
 * Neither fails because it found something. Drift is the designed outcome of §6.4's edit
 * detection, exactly like a refusal, and exiting non-zero for an expected outcome teaches a caller
 * to write `|| true`, which then also swallows the failures that matter.
 */

import path from "node:path";

import {
  inspectCompiled,
  type CompiledState,
  type DriftEntry,
  type DriftState,
} from "../core/drift.js";
import { readPath } from "../core/digest.js";
import { loadCompiledManifest, type CompiledManifestFailureCode } from "../core/compiled.js";
import { isInsideProject } from "../core/paths.js";

export type InspectFailureCode = CompiledManifestFailureCode | "PATH_ESCAPES_PROJECT";

export type InspectFailure = {
  ok: false;
  code: InspectFailureCode;
  message: string;
  suggestions: Array<string>;
  /** True when the CLI could have rejected this input before running anything. */
  usage: boolean;
};

export type StatusSuccess = {
  ok: true;
  /** False for a folder nobody has compiled into, which is a normal state and not a failure. */
  compiled: boolean;
  repository?: string;
  layers: CompiledState["layers"];
  agents: Array<string>;
  selected: CompiledState["selected"];
  entries: Array<DriftEntry>;
  counts: Record<DriftState, number>;
};

export type StatusResult = StatusSuccess | InspectFailure;

/** One layer's claim on the path asked about, and what has become of it. */
export type PathOwner = {
  layer: string;
  /** The version recorded for that layer, when the manifest carries one. */
  version?: string;
  /** The block's name, for a file nori-skillsets shares with the user rather than owns. */
  block?: string;
  state: DriftState;
};

export type ExplainSuccess = {
  ok: true;
  /** The path as the manifest spells it: project-relative, with forward slashes. */
  path: string;
  /**
   * Whether anything is at that path at all.
   *
   * Carried because `dpkg -S` gives the same message and the same exit status for "no package owns
   * this file" and "no such file", so a caller deciding whether it may create the path cannot use
   * the answer.
   */
  exists: boolean;
  owners: Array<PathOwner>;
};

export type ExplainResult = ExplainSuccess | InspectFailure;

const failure = (code: InspectFailureCode, message: string, usage = false): InspectFailure => ({
  ok: false,
  code,
  message,
  suggestions: [],
  usage,
});

const EMPTY_COUNTS: Record<DriftState, number> = {
  unchanged: 0,
  edited: 0,
  missing: 0,
  unmanaged: 0,
  unreadable: 0,
};

const countStates = (entries: ReadonlyArray<DriftEntry>): Record<DriftState, number> => {
  const counts = { ...EMPTY_COUNTS };
  for (const entry of entries) {
    counts[entry.state] += 1;
  }
  return counts;
};

/** Reports what is compiled into a folder, and what has happened to it since. */
export const statusOf = async (options: { root: string }): Promise<StatusResult> => {
  const inspected = await inspectCompiled(options.root);
  if (inspected.status === "failed") {
    return failure(inspected.code, inspected.message);
  }
  if (inspected.status === "absent") {
    return {
      ok: true,
      compiled: false,
      layers: [],
      agents: [],
      selected: {},
      entries: [],
      counts: { ...EMPTY_COUNTS },
    };
  }

  const { state } = inspected;
  const loaded = await loadCompiledManifest(options.root);
  return {
    ok: true,
    compiled: true,
    repository: loaded.status === "ok" ? loaded.manifest.repository : undefined,
    layers: state.layers,
    agents: state.agents,
    selected: state.selected,
    entries: state.entries,
    counts: countStates(state.entries),
  };
};

/**
 * The path as the manifest spells it, or nothing when it names something outside the project.
 *
 * Absolute, `./`-prefixed and plain relative spellings of one path have to give one answer, or an
 * agent that pasted a path out of a compile's output would be told nobody owns it.
 */
const withinProject = (root: string, target: string): string | undefined => {
  const absolute = path.resolve(root, target);
  if (!isInsideProject(root, absolute)) {
    return undefined;
  }
  return path.relative(root, absolute).split(path.sep).join("/");
};

/** Answers which layer owns a file, or which layers hold a block inside one. */
export const explainPath = async (options: {
  root: string;
  target: string;
}): Promise<ExplainResult> => {
  const relative = withinProject(options.root, options.target);
  if (relative === undefined) {
    return failure(
      "PATH_ESCAPES_PROJECT",
      `${options.target} is outside ${options.root}, and nori-skillsets only accounts for what it compiled ` +
        "into a project. Run this from that project, or name it with --project",
      true,
    );
  }

  const inspected = await inspectCompiled(options.root);
  if (inspected.status === "failed") {
    return failure(inspected.code, inspected.message);
  }

  const versions = new Map(
    inspected.status === "ok"
      ? inspected.state.layers.map((layer) => [layer.name, layer.version])
      : [],
  );
  const owners: Array<PathOwner> =
    inspected.status === "ok"
      ? inspected.state.entries
          .filter((entry) => entry.path === relative && entry.layer !== undefined)
          .map((entry) => {
            const layer = entry.layer as string;
            const version = versions.get(layer);
            return {
              layer,
              ...(version === undefined ? {} : { version }),
              ...(entry.block === undefined ? {} : { block: entry.block }),
              state: entry.state,
            };
          })
      : [];

  const disk = await readPath(path.resolve(options.root, relative));
  return { ok: true, path: relative, exists: disk.kind !== "absent", owners };
};
