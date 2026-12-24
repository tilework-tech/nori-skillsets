import fs from "node:fs/promises";
import path from "node:path";

import {
  canonicalBody,
  parseBlocks,
  spliceBlocks,
  type BlockFailureCode,
  type BlockStyle,
} from "./blocks.js";
import {
  COMPILED_MANIFEST_VERSION,
  loadCompiledManifest,
  saveCompiledManifest,
  type CompiledFileRecord,
  type CompiledLayer,
  type CompiledManifest,
  type CompiledManifestFailureCode,
} from "./compiled.js";
import { hashRecorded, hashText, readPath } from "./digest.js";
import { readJsonFile, writeFileAtomic, writeTextAtomic } from "./fsutil.js";
import { hashKeyValue, mergeKeys } from "./merge.js";
import { compiledStateDir, isInsideProject, staysInsideProject } from "./paths.js";

/**
 * A file nori-skillsets owns outright, because nori-skillsets created it.
 *
 * `builtin` marks the one layer that is not a cache entry — nori-skillsets' own meta-skill. It changes
 * nothing about how the file is written, claimed or removed; it exists so that a refusal names a
 * remedy the reader can actually perform, since "promote the change into that layer" is a dead end
 * for a layer `dir` cannot show them and `switch` will not accept.
 */
export type DesiredFile = {
  path: string;
  /** Text, or with `encoding: "base64"` the exact bytes of a binary file. */
  contents: string;
  encoding?: "base64";
  executable?: true;
  layer: string;
  builtin?: boolean;
};

/** One layer's block inside a file the user also owns. */
export type DesiredBlock = { path: string; style: BlockStyle; layer: string; body: string };

/** One managed key inside a shared JSON file, where nori-skillsets manages specific keys by name. */
export type DesiredMergeKey = { path: string; key: string; value: unknown; layer: string };

export type ApplyRequest = {
  /** The project being compiled into. Every path is relative to it and must stay inside it. */
  root: string;
  repository?: string;
  snapshots?: CompiledManifest["snapshots"];
  layers: ReadonlyArray<CompiledLayer>;
  agents: ReadonlyArray<string>;
  files: ReadonlyArray<DesiredFile>;
  blocks: ReadonlyArray<DesiredBlock>;
  mergeKeys?: ReadonlyArray<DesiredMergeKey>;
  /**
   * Claim a wanted path whose contents already match, instead of refusing it as unmanaged.
   *
   * Set only by `init`, whose whole contract is taking ownership of what a folder already has. As
   * a general rule it would be wrong: a skill somebody wrote by hand that happened to match one in
   * a skillset would be claimed by an ordinary `switch` and deleted by the `clear` after it.
   *
   * "Match" is the same comparison every other decision here uses, which normalises CRLF — so a
   * file whose line endings differ from what nori-skillsets would write is claimed and left exactly as it
   * is. That is deliberate: the alternative reintroduces the `core.autocrlf` false drift the
   * normalisation exists to kill, and the bytes on disk are the bytes that went into the cache, so
   * a later compile reproduces them.
   */
  adopt?: boolean;
};

export type RefusalCode =
  | BlockFailureCode
  | "PATH_ESCAPES_PROJECT"
  | "PATH_DUPLICATED"
  | "PATH_UNMANAGED"
  | "PATH_MODIFIED"
  | "PATH_NOT_A_FILE"
  | "PATH_UNWRITABLE"
  | "BLOCK_UNMANAGED"
  | "BLOCK_MODIFIED"
  | "MERGEKEY_MODIFIED"
  | "MERGEKEY_UNMANAGED";

/** A path nori-skillsets would not touch, and why. The run continues around it. */
export type Refusal = { path: string; code: RefusalCode; message: string };

/** A path nori-skillsets has stopped claiming, leaving the user's version in place. */
export type Handback = { path: string; message: string };

/**
 * What a run did, once it is known to have run at all.
 *
 * A path appears in exactly one of these. `kept` and `refusals` are both "nori-skillsets did not touch this",
 * split by whether nori-skillsets is still claiming it afterwards.
 */
export type ApplySuccess = {
  ok: true;
  written: Array<string>;
  unchanged: Array<string>;
  removed: Array<string>;
  kept: Array<Handback>;
  refusals: Array<Refusal>;
};

export type ApplyResult =
  ApplySuccess | { ok: false; code: CompiledManifestFailureCode; message: string };

/**
 * Directory removal stops for any of these and carries on with the next candidate.
 *
 * POSIX requires `EEXIST` and `ENOTEMPTY` to exist with distinct values precisely so both can be
 * tested, so checking only one is a portability bug. The second group is coreutils' "may be
 * non-empty" set, which must never be read as "empty, so it is safe to remove".
 */
const KEEP_DIRECTORY_CODES = new Set([
  "ENOTEMPTY",
  "EEXIST",
  "ENOENT",
  "ENOTDIR",
  "EACCES",
  "EPERM",
  "EROFS",
  "EBUSY",
]);

/**
 * Removes the directories that removing files has emptied, deepest first.
 *
 * Only the ancestors of paths actually removed are considered, and only while they stay strictly
 * inside the project — npm's own vacuum helper deleted the project directory itself because its
 * climb had no floor. Emptiness is decided by `rmdir` rather than by a `readdir` first: the
 * pre-check does not remove the need to handle the race afterwards, so it only adds a window.
 *
 * A `.DS_Store` or a `.gitkeep` therefore keeps its directory alive, which is the wanted outcome.
 * git cannot represent an empty directory at all, so a `.gitkeep` is somebody's deliberate choice
 * and deleting it to tidy up would be a functional regression traded for a cosmetic gain.
 */
const pruneEmptyDirectories = async (
  root: string,
  removed: ReadonlyArray<string>,
): Promise<void> => {
  const candidates = new Set<string>();
  for (const relative of removed) {
    let dir = path.dirname(path.resolve(root, relative));
    while (isInsideProject(root, dir)) {
      candidates.add(dir);
      dir = path.dirname(dir);
    }
  }

  const deepestFirst = [...candidates].sort(
    (left, right) => right.split(path.sep).length - left.split(path.sep).length,
  );
  for (const dir of deepestFirst) {
    try {
      await fs.rmdir(dir);
    } catch (err) {
      if (!KEEP_DIRECTORY_CODES.has((err as NodeJS.ErrnoException).code ?? "")) {
        throw err;
      }
    }
  }
};

/** Accumulates one run's outcome, so each step can record without threading five arrays around. */
type Run = {
  written: Array<string>;
  unchanged: Array<string>;
  removed: Array<string>;
  kept: Array<Handback>;
  refusals: Array<Refusal>;
  /** What the manifest will claim once the run finishes. */
  records: Array<CompiledFileRecord>;
  /** The recorded files this run leaves executable on a release's behalf. */
  executables: Array<string>;
  /** Paths actually deleted, which is what the directory prune walks up from. */
  deleted: Array<string>;
  /** Whether an unclaimed path already holding the wanted bytes may be claimed. */
  adopt: boolean;
};

/**
 * Whether nori-skillsets may touch this path at all.
 *
 * nori-skillsets' own state directory is excluded alongside anything outside the project: a layer shipping a
 * file at `.nori/manifest.json` would otherwise be written and then immediately overwritten by the
 * manifest save, and reported as edited on every run afterwards.
 */
const lexicallyAllowed = (root: string, relative: string): boolean => {
  const target = path.resolve(root, relative);
  const state = compiledStateDir(root);
  return isInsideProject(root, target) && target !== state && !isInsideProject(state, target);
};

const escapes = (root: string, relative: string): Refusal => ({
  path: relative,
  code: "PATH_ESCAPES_PROJECT",
  message:
    `refusing to touch ${JSON.stringify(relative)}: it resolves outside ${root}, or into nori-skillsets' ` +
    `own state at ${compiledStateDir(root)}, or follows an unsafe symlink`,
});

/**
 * Whether a file holding the wanted contents still has the wrong executable bit. A bit nori-skillsets
 * did not set is somebody else's choice and is left. Windows has no such bit to compare.
 */
const hasWrongMode = async (
  absolute: string,
  executable: boolean,
  wasExecutable: boolean,
): Promise<boolean> => {
  if (process.platform === "win32" || (!executable && !wasExecutable)) return false;
  return (((await fs.stat(absolute)).mode & 0o100) !== 0) !== executable;
};

const applyFile = async (
  root: string,
  desired: DesiredFile,
  claimed: CompiledFileRecord | undefined,
  wasExecutable: boolean,
  run: Run,
) => {
  const absolute = path.resolve(root, desired.path);
  const claim = claimed?.sha256;
  const executable = desired.executable === true;
  // Keeping a claim means writing back the whole record that carried it, digest and layer
  // together. An entry rebuilt from the digest alone loses the layer, and a manifest that fails
  // its own schema on the next read wedges the folder rather than merely losing information.
  const keepClaim = () => {
    if (claimed !== undefined) {
      run.records.push(claimed);
      if (wasExecutable) run.executables.push(desired.path);
    }
  };
  const binary = desired.encoding === "base64";
  const bytes = binary
    ? Buffer.from(desired.contents, "base64")
    : Buffer.from(desired.contents, "utf8");
  const claimWritten = (sha256: string) => {
    const record: CompiledFileRecord = {
      ...claimed,
      path: desired.path,
      sha256,
      layer: desired.layer,
    };
    if (binary) record.binary = true;
    else delete record.binary;
    run.records.push(record);
    if (executable) run.executables.push(desired.path);
  };
  const disk = await readPath(absolute);

  if (disk.kind === "directory") {
    run.refusals.push({
      path: desired.path,
      code: "PATH_NOT_A_FILE",
      message: `${absolute} is a directory, so nori-skillsets did not write the file it wanted to put there`,
    });
    keepClaim();
    return;
  }

  // A claim is checked with the digest it was recorded with, and the new content with its own, so a
  // path that changes between text and binary across releases is still compared fairly.
  const onDisk = disk.kind === "file" ? hashRecorded(disk.bytes, binary) : undefined;
  const claimedOnDisk =
    disk.kind === "file" && claimed !== undefined
      ? hashRecorded(disk.bytes, claimed.binary)
      : undefined;

  const wanted = hashRecorded(bytes, binary);

  if (claim === undefined) {
    // Adopting takes the claim on a file nori-skillsets did not write, but only where the content already
    // matches what it was about to write — so the branch below cannot reach a write, and
    // "adopting never destroys anything" is a property of the condition rather than a promise.
    // Any other difference stays the refusal every verb but `init` depends on.
    if (onDisk !== undefined && !(run.adopt && onDisk === wanted)) {
      run.refusals.push({
        path: desired.path,
        code: "PATH_UNMANAGED",
        message:
          `${absolute} already exists and nori-skillsets did not write it, so it was left alone. Move it ` +
          "aside if you want the compiled version instead",
      });
      return;
    }
  } else if (claimedOnDisk !== undefined && claimedOnDisk !== claim) {
    run.refusals.push({
      path: desired.path,
      code: "PATH_MODIFIED",
      message:
        `${absolute} has been edited since nori-skillsets wrote it, so it was left alone. ` +
        (desired.builtin === true
          ? "It is nori-skillsets' own, so there is no layer to promote it into: discard the edit and " +
            "compile again, or ship a skill of that name in one of your own layers to replace it"
          : `Promote the change into the "${desired.layer}" layer, or discard it, and compile again`),
    });
    keepClaim();
    return;
  }

  // Adopting never writes, so a file being claimed for the first time keeps the mode it has.
  if (
    onDisk === wanted &&
    (claim === undefined || !(await hasWrongMode(absolute, executable, wasExecutable)))
  ) {
    run.unchanged.push(desired.path);
    claimWritten(wanted);
    return;
  }

  try {
    await fs.mkdir(path.dirname(absolute), { recursive: true });
    await writeFileAtomic(absolute, binary ? bytes : desired.contents, executable);
  } catch (err) {
    run.refusals.push({
      path: desired.path,
      code: "PATH_UNWRITABLE",
      message: unwritable(absolute, err),
    });
    keepClaim();
    return;
  }

  run.written.push(desired.path);
  claimWritten(wanted);
};

/** Every other refusal states a next action, so a bare errno would be the one that does not. */
const unwritable = (absolute: string, err: unknown): string =>
  `nori-skillsets could not write ${absolute}: ${(err as Error).message}. ` +
  "Clear whatever is in the way, or fix the permissions on the directory, and compile again";

const notAFile = (relative: string, absolute: string, detail: string, run: Run) => {
  run.refusals.push({
    path: relative,
    code: "PATH_NOT_A_FILE",
    message: `${absolute} ${detail}, so nori-skillsets left it alone rather than deleting it`,
  });
};

const removeFile = async (root: string, claimed: CompiledFileRecord, run: Run) => {
  const relative = claimed.path;
  const absolute = path.resolve(root, relative);

  // The writer follows a symlink to what it names, so a link at a claimed path means nori-skillsets' content
  // is in the target. Deleting the link would take the user's link and orphan the content.
  const link = await fs.lstat(absolute).catch(() => undefined);
  if (link?.isSymbolicLink() === true) {
    notAFile(relative, absolute, "is a symlink rather than the file nori-skillsets wrote", run);
    run.records.push(claimed);
    return;
  }

  const disk = await readPath(absolute);

  if (disk.kind === "absent") {
    run.removed.push(relative);
    run.deleted.push(relative);
    return;
  }

  if (disk.kind === "directory") {
    notAFile(relative, absolute, "is a directory rather than the file nori-skillsets wrote", run);
    run.records.push(claimed);
    return;
  }

  if (disk.kind === "file" && hashRecorded(disk.bytes, claimed.binary) !== claimed.sha256) {
    run.kept.push({
      path: relative,
      message:
        `${absolute} has been edited since nori-skillsets wrote it, so it was not deleted. It is yours now; ` +
        "nori-skillsets has stopped tracking it",
    });
    return;
  }

  try {
    await fs.unlink(absolute);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      run.removed.push(relative);
      run.deleted.push(relative);
      return;
    }
    // `unlink` is the narrowest primitive on purpose. A recursive delete here would take whatever
    // the user put at this path away with it and report success.
    notAFile(relative, absolute, "is no longer the file nori-skillsets wrote", run);
    run.records.push(claimed);
    return;
  }

  run.removed.push(relative);
  run.deleted.push(relative);
};

type BlockClaim = { sha256: string; layer: string; style: BlockStyle };

/**
 * Brings one shared file to the blocks `desired` describes.
 *
 * Every claimed block is checked whether or not its layer still wants it, because dropping a layer
 * is not consent to discard what somebody wrote inside its block. Unlike a whole file, a block
 * cannot be handed back — leaving unclaimed sentinels behind would make nori-skillsets refuse the file for
 * ever — so a drifted block keeps its claim and keeps being reported.
 */
const applyBlocks = async (
  root: string,
  relative: string,
  desired: ReadonlyArray<DesiredBlock>,
  claims: Map<string, BlockClaim>,
  run: Run,
) => {
  const absolute = path.resolve(root, relative);
  const style = desired[0]?.style ?? [...claims.values()][0]?.style ?? "html";
  const keepClaims = () => {
    for (const [layer, claim] of claims) {
      run.records.push({
        path: relative,
        sha256: claim.sha256,
        layer: claim.layer,
        block: layer,
        style: claim.style,
      });
    }
  };

  const disk = await readPath(absolute);
  if (disk.kind === "directory") {
    run.refusals.push({
      path: relative,
      code: "PATH_NOT_A_FILE",
      message: `${absolute} is a directory, so nori-skillsets could not write its blocks into it`,
    });
    keepClaims();
    return;
  }
  const existing = disk.kind === "file" ? disk.bytes.toString("utf8") : undefined;
  const text = existing ?? "";

  const parsed = parseBlocks(text, style, absolute);
  if (!parsed.ok) {
    run.refusals.push({ path: relative, code: parsed.code, message: parsed.message });
    keepClaims();
    return;
  }
  const onDisk = new Map(parsed.blocks.map((block) => [block.name, block.body]));

  let refused = false;
  for (const [layer, claim] of claims) {
    const body = onDisk.get(layer);
    if (body !== undefined && hashText(canonicalBody(body)) !== claim.sha256) {
      run.refusals.push({
        path: relative,
        code: "BLOCK_MODIFIED",
        message:
          `${absolute}: the block for "${layer}" has been edited since nori-skillsets wrote it, so the ` +
          `file was left alone. Promote the change into that layer, or discard it, and compile again`,
      });
      refused = true;
    }
  }
  // Every block on disk, not only the ones a layer currently wants. The region is rewritten as a
  // unit, so a block nori-skillsets has no claim for would simply vanish — and the manifest is gitignored
  // while the instruction file is not, so a fresh clone is exactly the state where every block is
  // present and no claim is.
  for (const layer of onDisk.keys()) {
    if (!claims.has(layer)) {
      run.refusals.push({
        path: relative,
        code: "BLOCK_UNMANAGED",
        message:
          `${absolute} already carries a block for "${layer}" that nori-skillsets has no record of ` +
          "writing, so the file was left alone. Remove that block if you want the compiled one",
      });
      refused = true;
    }
  }
  if (refused) {
    keepClaims();
    return;
  }

  const spliced = spliceBlocks(
    text,
    desired.map((block) => ({ name: block.layer, body: block.body })),
    style,
    absolute,
  );
  if (!spliced.ok) {
    run.refusals.push({ path: relative, code: spliced.code, message: spliced.message });
    keepClaims();
    return;
  }

  const record = () => {
    for (const block of desired) {
      run.records.push({
        path: relative,
        sha256: hashText(canonicalBody(block.body)),
        layer: block.layer,
        block: block.layer,
        style: block.style,
      });
    }
  };

  if (spliced.text === existing) {
    (desired.length > 0 ? run.unchanged : run.removed).push(relative);
    record();
    return;
  }

  // Nothing but nori-skillsets' blocks was ever in this file, so taking them out takes the file with them.
  // Deciding from the result rather than from a "nori-skillsets created this" flag means the manifest cannot
  // disagree with what is actually on disk.
  if (spliced.text === "") {
    await fs.unlink(absolute).catch((err: NodeJS.ErrnoException) => {
      if (err.code !== "ENOENT") {
        throw err;
      }
    });
    run.removed.push(relative);
    run.deleted.push(relative);
    return;
  }

  try {
    await fs.mkdir(path.dirname(absolute), { recursive: true });
    await writeTextAtomic(absolute, spliced.text);
  } catch (err) {
    run.refusals.push({
      path: relative,
      code: "PATH_UNWRITABLE",
      message: unwritable(absolute, err),
    });
    keepClaims();
    return;
  }

  (desired.length > 0 ? run.written : run.removed).push(relative);
  record();
};

type MergeKeyClaim = { sha256: string; layer: string };

/**
 * Brings one shared JSON file to the merge keys `desired` describes.
 *
 * Each key nori-skillsets manages is tracked independently — editing the `hooks` key does not block an update
 * to a future `statusLine` key in the same file, and removing a key leaves every other key (user
 * and managed alike) exactly as it was.
 */
const applyMergeKeys = async (
  root: string,
  relative: string,
  desired: ReadonlyArray<DesiredMergeKey>,
  claims: Map<string, MergeKeyClaim>,
  run: Run,
) => {
  const absolute = path.resolve(root, relative);
  const keepClaims = () => {
    for (const [key, claim] of claims) {
      run.records.push({ path: relative, sha256: claim.sha256, layer: claim.layer, mergeKey: key });
    }
  };

  const read = await readJsonFile(absolute);
  let existing: Record<string, unknown> = {};
  if (read.status === "ok") {
    if (typeof read.value !== "object" || read.value === null || Array.isArray(read.value)) {
      run.refusals.push({
        path: relative,
        code: "PATH_NOT_A_FILE",
        message:
          `${absolute} is valid JSON but its root is not an object, so nori-skillsets could not merge its ` +
          "keys into it",
      });
      keepClaims();
      return;
    }
    existing = read.value as Record<string, unknown>;
  } else if (read.status !== "absent") {
    run.refusals.push({
      path: relative,
      code: "PATH_NOT_A_FILE",
      message: `${absolute} exists but is not valid JSON, so nori-skillsets could not merge its keys into it`,
    });
    keepClaims();
    return;
  }

  let refused = false;
  for (const [key, claim] of claims) {
    if (key in existing && hashKeyValue(existing[key]) !== claim.sha256) {
      run.refusals.push({
        path: relative,
        code: "MERGEKEY_MODIFIED",
        message:
          `${absolute}: the "${key}" key has been edited since nori-skillsets wrote it, so the file was ` +
          "left alone. Promote the change into the layer, or discard it, and compile again",
      });
      refused = true;
    }
  }
  for (const key of Object.keys(existing)) {
    if (desired.some((d) => d.key === key) && !claims.has(key)) {
      run.refusals.push({
        path: relative,
        code: "MERGEKEY_UNMANAGED",
        message:
          `${absolute} already has a "${key}" key that nori-skillsets has no record of writing, so it was ` +
          "left alone. Remove that key if you want the compiled one",
      });
      refused = true;
    }
  }
  if (refused) {
    keepClaims();
    return;
  }

  const managedValues: Record<string, unknown> = {};
  for (const mk of desired) {
    managedValues[mk.key] = mk.value;
  }

  const claimedKeys = new Set(claims.keys());
  const removedKeys = [...claimedKeys].filter((key) => !desired.some((d) => d.key === key));

  const base = { ...existing };
  for (const key of removedKeys) {
    delete base[key];
  }

  const merged = mergeKeys(base, managedValues);

  const record = () => {
    for (const mk of desired) {
      run.records.push({
        path: relative,
        sha256: hashKeyValue(mk.value),
        layer: mk.layer,
        mergeKey: mk.key,
      });
    }
  };

  const mergedText = `${JSON.stringify(merged, null, 2)}\n`;
  const existingText =
    read.status === "absent" ? undefined : `${JSON.stringify(existing, null, 2)}\n`;

  if (mergedText === existingText) {
    (desired.length > 0 ? run.unchanged : run.removed).push(relative);
    record();
    return;
  }

  if (desired.length === 0 && removedKeys.length > 0) {
    if (Object.keys(merged).length === 0) {
      await fs.unlink(absolute).catch((err: NodeJS.ErrnoException) => {
        if (err.code !== "ENOENT") {
          throw err;
        }
      });
      run.removed.push(relative);
      run.deleted.push(relative);
      return;
    }
  }

  try {
    await fs.mkdir(path.dirname(absolute), { recursive: true });
    await writeTextAtomic(absolute, mergedText);
  } catch (err) {
    run.refusals.push({
      path: relative,
      code: "PATH_UNWRITABLE",
      message: unwritable(absolute, err),
    });
    keepClaims();
    return;
  }

  (desired.length > 0 ? run.written : run.removed).push(relative);
  record();
};

/**
 * Brings a project folder to the compiled output `request` describes, and records what it did.
 *
 * Called with nothing wanted, this *is* `clear`: removal is not a separate code path, so the two
 * cannot come to disagree about which files nori-skillsets considers its own.
 *
 * Refusals are per path and never abort the run. `git checkout` names every offending file and
 * abandons the whole operation, which is the wrong shape here — one edited skill would block every
 * other layer from updating, and each refusal already leaves the user's version in place, so the
 * result is coherent rather than half applied.
 *
 * The manifest is written last. Both orderings lose something on a crash: manifest-first leaves it
 * claiming digests for content that was never written, and manifest-last leaves a file on disk with
 * no entry. Manifest-last is chosen because false drift is the worse failure — spurious prompts are
 * what taught a generation of administrators to reach for a force flag — and the orphaned file
 * folds into the "something that is not mine is here" refusal that has to exist anyway.
 */
export const applyOutputs = async (request: ApplyRequest): Promise<ApplyResult> => {
  const { root } = request;

  const load = await loadCompiledManifest(root);
  if (load.status === "failed") {
    // Writing over files it can no longer account for is the one thing this must never do.
    return { ok: false, code: load.code, message: load.message };
  }
  const previous: CompiledManifest | undefined = load.status === "ok" ? load.manifest : undefined;
  const paths = new Set([
    ...request.files.map((file) => file.path),
    ...request.blocks.map((block) => block.path),
    ...(request.mergeKeys ?? []).map((key) => key.path),
    ...(previous?.files ?? []).map((file) => file.path),
  ]);
  const outside = new Set<string>();
  for (const relative of paths) {
    if (!(await staysInsideProject(root, path.resolve(root, relative)))) outside.add(relative);
  }
  const mayTouch = (project: string, relative: string): boolean =>
    lexicallyAllowed(project, relative) && !outside.has(relative);

  const claimedFiles = new Map<string, CompiledFileRecord>();
  const claimedBlocks = new Map<string, Map<string, BlockClaim>>();
  const claimedMergeKeys = new Map<string, Map<string, { sha256: string; layer: string }>>();
  for (const record of previous?.files ?? []) {
    if (record.mergeKey !== undefined) {
      const perPath = claimedMergeKeys.get(record.path) ?? new Map();
      perPath.set(record.mergeKey, { sha256: record.sha256, layer: record.layer });
      claimedMergeKeys.set(record.path, perPath);
      continue;
    }
    if (record.block === undefined) {
      claimedFiles.set(record.path, record);
      continue;
    }
    const perPath = claimedBlocks.get(record.path) ?? new Map<string, BlockClaim>();
    perPath.set(record.block, {
      sha256: record.sha256,
      layer: record.layer,
      style: record.style ?? "html",
    });
    claimedBlocks.set(record.path, perPath);
  }

  const run: Run = {
    written: [],
    unchanged: [],
    removed: [],
    kept: [],
    refusals: [],
    records: [],
    executables: [],
    deleted: [],
    adopt: request.adopt === true,
  };

  // Two layers wanting the same file is spec §6.2's collision, and resolving it belongs to whoever
  // computed the desired set. Writing both here would leave the path in two outcome buckets with
  // two manifest records, and report the second as "already exists and nori-skillsets did not write it".
  const seen = new Set<string>();
  const duplicated = new Set<string>();
  for (const desired of request.files) {
    if (seen.has(desired.path)) {
      duplicated.add(desired.path);
    }
    seen.add(desired.path);
  }

  const previousExecutables = new Set(previous?.executables);
  const wanted = new Set<string>();
  for (const desired of request.files) {
    if (!mayTouch(root, desired.path)) {
      run.refusals.push(escapes(root, desired.path));
      continue;
    }
    if (duplicated.has(desired.path)) {
      if (!wanted.has(desired.path)) {
        wanted.add(desired.path);
        run.refusals.push({
          path: desired.path,
          code: "PATH_DUPLICATED",
          message:
            `more than one layer wants to write ${desired.path}, so nori-skillsets wrote none of them. ` +
            "Decide which layer owns it before compiling again",
        });
      }
      continue;
    }
    wanted.add(desired.path);
    await applyFile(
      root,
      desired,
      claimedFiles.get(desired.path),
      previousExecutables.has(desired.path),
      run,
    );
  }

  const desiredBlocks = new Map<string, Array<DesiredBlock>>();
  for (const block of request.blocks) {
    if (!mayTouch(root, block.path)) {
      run.refusals.push(escapes(root, block.path));
      continue;
    }
    const perPath = desiredBlocks.get(block.path) ?? [];
    perPath.push(block);
    desiredBlocks.set(block.path, perPath);
  }
  // A shared file whose last layer has gone away still has to be visited, or its block would be
  // left behind with nobody claiming it. A claim comes off disk, where a user can hand-edit it, so
  // it is checked exactly as a desired path is — this is the arm that deletes.
  const blockPaths = [
    ...desiredBlocks.keys(),
    ...[...claimedBlocks.keys()].filter(
      (relative) => !desiredBlocks.has(relative) && mayTouch(root, relative),
    ),
  ];
  for (const [relative, claims] of claimedBlocks) {
    if (!desiredBlocks.has(relative) && !mayTouch(root, relative)) {
      run.refusals.push(escapes(root, relative));
      for (const [layer, claim] of claims) {
        run.records.push({
          path: relative,
          sha256: claim.sha256,
          layer: claim.layer,
          block: layer,
          style: claim.style,
        });
      }
    }
  }
  for (const relative of blockPaths) {
    await applyBlocks(
      root,
      relative,
      desiredBlocks.get(relative) ?? [],
      claimedBlocks.get(relative) ?? new Map(),
      run,
    );
  }

  // Merge keys: managed top-level keys in shared JSON files.
  const desiredKeysByPath = new Map<string, Array<DesiredMergeKey>>();
  for (const mk of request.mergeKeys ?? []) {
    if (!mayTouch(root, mk.path)) {
      run.refusals.push(escapes(root, mk.path));
      continue;
    }
    const perPath = desiredKeysByPath.get(mk.path) ?? [];
    perPath.push(mk);
    desiredKeysByPath.set(mk.path, perPath);
  }
  for (const [relative, claims] of claimedMergeKeys) {
    if (!desiredKeysByPath.has(relative) && !mayTouch(root, relative)) {
      run.refusals.push(escapes(root, relative));
      for (const [key, claim] of claims) {
        run.records.push({
          path: relative,
          sha256: claim.sha256,
          layer: claim.layer,
          mergeKey: key,
        });
      }
    }
  }
  const mergeKeyPaths = [
    ...desiredKeysByPath.keys(),
    ...[...claimedMergeKeys.keys()].filter(
      (relative) => !desiredKeysByPath.has(relative) && mayTouch(root, relative),
    ),
  ];
  for (const relative of mergeKeyPaths) {
    await applyMergeKeys(
      root,
      relative,
      desiredKeysByPath.get(relative) ?? [],
      claimedMergeKeys.get(relative) ?? new Map(),
      run,
    );
  }

  for (const [relative, claimed] of claimedFiles) {
    if (wanted.has(relative)) {
      continue;
    }
    if (!mayTouch(root, relative)) {
      run.refusals.push(escapes(root, relative));
      run.records.push(claimed);
      continue;
    }
    await removeFile(root, claimed, run);
  }

  await pruneEmptyDirectories(root, run.deleted);

  await saveCompiledManifest(root, {
    ...previous,
    manifestVersion: COMPILED_MANIFEST_VERSION,
    repository: request.repository ?? previous?.repository,
    snapshots: request.snapshots ?? previous?.snapshots,
    layers: [...request.layers],
    agents: [...request.agents],
    files: run.records,
    executables: run.executables.length > 0 ? run.executables : undefined,
  });

  return {
    ok: true,
    written: run.written,
    unchanged: run.unchanged,
    removed: run.removed,
    kept: run.kept,
    refusals: run.refusals,
  };
};
