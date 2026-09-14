/**
 * What became of the files nori-skillsets last wrote here, without changing any of them.
 *
 * Spec §6.4 records a digest per owned file and per managed block so that a compile can refuse to
 * clobber an edit. The same record answers "what is compiled in this folder, and has anything
 * changed underneath me" for free, which is what spec §9's `status` and `explain <path>` are.
 *
 * The comparisons here are deliberately the same ones {@link applyOutputs} makes, over the same
 * helpers, because an inspection that disagreed with the compiler would be believed and be wrong.
 * What it does *not* do is recompile: a folder must stay inspectable after its cached skillsets are
 * gone, and re-reading the cache would make the answer depend on state the folder does not hold.
 */

import path from "node:path";

import { canonicalBody, parseBlocks, type BlockStyle } from "./blocks.js";
import {
  loadCompiledManifest,
  type CompiledFileRecord,
  type CompiledLayer,
  type CompiledManifestFailureCode,
  type CompiledSelection,
} from "./compiled.js";
import { hashBytes, hashText, readPath } from "./digest.js";
import { readJsonFile } from "./fsutil.js";
import { hashKeyValue } from "./merge.js";

/**
 * What one recorded path or block is doing now.
 *
 * Mutually exclusive, and words rather than a positional column string: rpm's `S.5....T.` is
 * shaped that way because its nine checks are independent and can fail together, which these
 * cannot. Each name is an observation of the state that would produce the matching refusal —
 * `edited` is `PATH_MODIFIED`/`BLOCK_MODIFIED`, `unmanaged` is `BLOCK_UNMANAGED`, `unreadable`
 * covers `PATH_NOT_A_FILE` and a file whose sentinels no longer parse.
 */
export type DriftState = "unchanged" | "edited" | "missing" | "unmanaged" | "unreadable";

/**
 * One recorded path, or one managed block inside one.
 *
 * `layer` is absent only for an `unmanaged` block, which by definition nobody claimed.
 */
export type DriftEntry = {
  path: string;
  state: DriftState;
  layer?: string;
  /** The block's name inside a shared file. Absent for a file nori-skillsets owns outright. */
  block?: string;
};

export type CompiledState = {
  layers: Array<CompiledLayer>;
  agents: Array<string>;
  selected: Record<string, CompiledSelection>;
  entries: Array<DriftEntry>;
};

export type InspectResult =
  | { status: "ok"; state: CompiledState }
  | { status: "absent" }
  | { status: "failed"; code: CompiledManifestFailureCode; message: string };

type BlockClaim = { record: CompiledFileRecord; block: string };

/** The state of one file nori-skillsets owns outright. */
const fileState = async (root: string, record: CompiledFileRecord): Promise<DriftState> => {
  const disk = await readPath(path.resolve(root, record.path));
  if (disk.kind === "directory") {
    return "unreadable";
  }
  if (disk.kind === "absent") {
    return "missing";
  }
  return hashBytes(disk.bytes) === record.sha256 ? "unchanged" : "edited";
};

/**
 * The state of every block claimed in one shared file, plus any block nobody claimed.
 *
 * A block nori-skillsets has no record of is reported rather than passed over: the compiled manifest is
 * gitignored and the instruction file is not, so a colleague cloning the repository has every block
 * present and no claim for any of them, and that is precisely the state that must never read clean.
 */
const blockStates = async (
  root: string,
  file: string,
  claims: ReadonlyArray<BlockClaim>,
): Promise<Array<DriftEntry>> => {
  const style: BlockStyle = claims[0]?.record.style ?? "html";
  const claimed = (state: DriftState): Array<DriftEntry> =>
    claims.map((claim) => ({
      path: file,
      state,
      layer: claim.record.layer,
      block: claim.block,
    }));

  const disk = await readPath(path.resolve(root, file));
  if (disk.kind === "directory") {
    return claimed("unreadable");
  }
  if (disk.kind === "absent") {
    return claimed("missing");
  }

  const parsed = parseBlocks(disk.bytes.toString("utf8"), style, file);
  if (!parsed.ok) {
    return claimed("unreadable");
  }

  const onDisk = new Map(parsed.blocks.map((block) => [block.name, block.body]));
  const entries: Array<DriftEntry> = [];
  for (const claim of claims) {
    const body = onDisk.get(claim.block);
    entries.push({
      path: file,
      layer: claim.record.layer,
      block: claim.block,
      state:
        body === undefined
          ? "missing"
          : hashText(canonicalBody(body)) === claim.record.sha256
            ? "unchanged"
            : "edited",
    });
  }
  for (const name of onDisk.keys()) {
    if (!claims.some((claim) => claim.block === name)) {
      entries.push({ path: file, block: name, state: "unmanaged" });
    }
  }
  return entries;
};

/** The state of every managed key claimed in one shared JSON file. */
const mergeKeyStates = async (
  root: string,
  file: string,
  claims: ReadonlyArray<{ record: CompiledFileRecord; key: string }>,
): Promise<Array<DriftEntry>> => {
  const read = await readJsonFile(path.resolve(root, file));
  if (read.status === "absent") {
    return claims.map((claim) => ({
      path: file,
      layer: claim.record.layer,
      block: claim.key,
      state: "missing" as DriftState,
    }));
  }
  if (read.status !== "ok" || typeof read.value !== "object" || read.value === null) {
    return claims.map((claim) => ({
      path: file,
      layer: claim.record.layer,
      block: claim.key,
      state: "unreadable" as DriftState,
    }));
  }
  const existing = read.value as Record<string, unknown>;
  return claims.map((claim) => {
    const value = existing[claim.key];
    if (value === undefined) {
      return {
        path: file,
        layer: claim.record.layer,
        block: claim.key,
        state: "missing" as DriftState,
      };
    }
    return {
      path: file,
      layer: claim.record.layer,
      block: claim.key,
      state:
        hashKeyValue(value) === claim.record.sha256
          ? ("unchanged" as DriftState)
          : ("edited" as DriftState),
    };
  });
};

/**
 * Reads the manifest and re-checks everything it claims. Writes nothing.
 *
 * Claims are visited in the order the manifest records them, which is the order the compiler
 * produced them, so a shared file's blocks come back in stack order.
 */
export const inspectCompiled = async (root: string): Promise<InspectResult> => {
  const load = await loadCompiledManifest(root);
  if (load.status !== "ok") {
    return load;
  }

  const byBlockFile = new Map<string, Array<BlockClaim>>();
  const byMergeKeyFile = new Map<string, Array<{ record: CompiledFileRecord; key: string }>>();
  const entries: Array<DriftEntry> = [];
  for (const record of load.manifest.files) {
    if (record.mergeKey !== undefined) {
      byMergeKeyFile.set(record.path, [
        ...(byMergeKeyFile.get(record.path) ?? []),
        { record, key: record.mergeKey },
      ]);
      continue;
    }
    if (record.block === undefined) {
      entries.push({
        path: record.path,
        layer: record.layer,
        state: await fileState(root, record),
      });
      continue;
    }
    byBlockFile.set(record.path, [
      ...(byBlockFile.get(record.path) ?? []),
      { record, block: record.block },
    ]);
  }
  for (const [file, claims] of byBlockFile) {
    entries.push(...(await blockStates(root, file, claims)));
  }
  for (const [file, claims] of byMergeKeyFile) {
    entries.push(...(await mergeKeyStates(root, file, claims)));
  }

  return {
    status: "ok",
    state: {
      layers: load.manifest.layers,
      agents: load.manifest.agents,
      selected: load.manifest.selected ?? {},
      entries,
    },
  };
};
