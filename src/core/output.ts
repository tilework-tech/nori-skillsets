import crypto from "node:crypto";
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
  type CompiledSelection,
} from "./compiled.js";
import { writeTextAtomic } from "./fsutil.js";
import { compiledStateDir, isInsideProject } from "./paths.js";

/** A file nori owns outright, because nori created it. */
export type DesiredFile = { path: string; contents: string; layer: string };

/** One layer's block inside a file the user also owns. */
export type DesiredBlock = { path: string; style: BlockStyle; layer: string; body: string };

export type ApplyRequest = {
  /** The project being compiled into. Every path is relative to it and must stay inside it. */
  root: string;
  layers: ReadonlyArray<CompiledLayer>;
  agents: ReadonlyArray<string>;
  files: ReadonlyArray<DesiredFile>;
  blocks: ReadonlyArray<DesiredBlock>;
  /** What each versioned unit resolved to, keyed as `skills/<name>`. Recorded, never acted on. */
  selected?: Readonly<Record<string, CompiledSelection>>;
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
  | "BLOCK_MODIFIED";

/** A path nori would not touch, and why. The run continues around it. */
export type Refusal = { path: string; code: RefusalCode; message: string };

/** A path nori has stopped claiming, leaving the user's version in place. */
export type Handback = { path: string; message: string };

/**
 * What a run did, once it is known to have run at all.
 *
 * A path appears in exactly one of these. `kept` and `refusals` are both "nori did not touch this",
 * split by whether nori is still claiming it afterwards.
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

const CR = 0x0d;
const LF = 0x0a;

/**
 * Collapses CRLF to LF without decoding, so that only line endings are normalised.
 *
 * Decoding to a string first would turn invalid UTF-8 in a file the user damaged into U+FFFD,
 * which re-encodes to different bytes — so the file would hash as unmodified precisely when
 * something had gone wrong with it.
 */
const withUnixEndings = (bytes: Buffer): Buffer => {
  const out = Buffer.allocUnsafe(bytes.length);
  let length = 0;
  for (let index = 0; index < bytes.length; index += 1) {
    if (bytes[index] === CR && bytes[index + 1] === LF) {
      continue;
    }
    out[length] = bytes[index] as number;
    length += 1;
  }
  return out.subarray(0, length);
};

/**
 * sha256, not md5.
 *
 * The usual "md5 is fine for non-adversarial change detection" argument does not apply: the
 * protected files *are* the agent's instructions, so this check is a prompt-injection boundary and
 * md5 chosen-prefix collisions are practical.
 *
 * Line endings are normalised first because `core.autocrlf` and a Windows checkout both rewrite
 * files nobody touched, and reporting that as an edit refuses to compile for a change the user did
 * not make. The cost is recorded rather than hidden: this is a text-only rule, and binary assets
 * would have to hash raw bytes.
 */
const hashBytes = (bytes: Buffer): string =>
  crypto.createHash("sha256").update(withUnixEndings(bytes)).digest("hex");

const hashText = (text: string): string => hashBytes(Buffer.from(text, "utf8"));

type DiskRead = { kind: "absent" } | { kind: "file"; bytes: Buffer } | { kind: "directory" };

/**
 * Reads a path, separating "nothing there" from "something that is not a file".
 *
 * `ENOTDIR` counts as absent: it means a component of the path is a file, so nothing can be at the
 * path itself. Any other error is left to bubble, because it is not a case this can act on.
 */
const readPath = async (file: string): Promise<DiskRead> => {
  try {
    return { kind: "file", bytes: await fs.readFile(file) };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") {
      return { kind: "absent" };
    }
    if (code === "EISDIR") {
      return { kind: "directory" };
    }
    throw err;
  }
};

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
  /** Paths actually deleted, which is what the directory prune walks up from. */
  deleted: Array<string>;
};

/**
 * Whether nori may touch this path at all.
 *
 * Nori's own state directory is excluded alongside anything outside the project: a layer shipping a
 * file at `.nori/manifest.json` would otherwise be written and then immediately overwritten by the
 * manifest save, and reported as edited on every run afterwards.
 */
const mayTouch = (root: string, relative: string): boolean => {
  const target = path.resolve(root, relative);
  const state = compiledStateDir(root);
  return isInsideProject(root, target) && target !== state && !isInsideProject(state, target);
};

const escapes = (root: string, relative: string): Refusal => ({
  path: relative,
  code: "PATH_ESCAPES_PROJECT",
  message:
    `refusing to touch ${JSON.stringify(relative)}: it resolves outside ${root}, or into nori's ` +
    `own state at ${compiledStateDir(root)}`,
});

const applyFile = async (
  root: string,
  desired: DesiredFile,
  claimed: CompiledFileRecord | undefined,
  run: Run,
) => {
  const absolute = path.resolve(root, desired.path);
  const claim = claimed?.sha256;
  // Keeping a claim means writing back the whole record that carried it, digest and layer
  // together. An entry rebuilt from the digest alone loses the layer, and a manifest that fails
  // its own schema on the next read wedges the folder rather than merely losing information.
  const keepClaim = () => {
    if (claimed !== undefined) {
      run.records.push(claimed);
    }
  };
  const claimWritten = (sha256: string) => {
    run.records.push({ ...claimed, path: desired.path, sha256, layer: desired.layer });
  };
  const disk = await readPath(absolute);

  if (disk.kind === "directory") {
    run.refusals.push({
      path: desired.path,
      code: "PATH_NOT_A_FILE",
      message: `${absolute} is a directory, so nori did not write the file it wanted to put there`,
    });
    keepClaim();
    return;
  }

  const onDisk = disk.kind === "file" ? hashBytes(disk.bytes) : undefined;

  if (claim === undefined) {
    if (onDisk !== undefined) {
      run.refusals.push({
        path: desired.path,
        code: "PATH_UNMANAGED",
        message:
          `${absolute} already exists and nori did not write it, so it was left alone. Move it ` +
          "aside if you want the compiled version instead",
      });
      return;
    }
  } else if (onDisk !== undefined && onDisk !== claim) {
    run.refusals.push({
      path: desired.path,
      code: "PATH_MODIFIED",
      message:
        `${absolute} has been edited since nori wrote it, so it was left alone. Promote the ` +
        `change into the "${desired.layer}" layer, or discard it, and compile again`,
    });
    keepClaim();
    return;
  }

  const wanted = hashText(desired.contents);
  if (onDisk === wanted) {
    run.unchanged.push(desired.path);
    claimWritten(wanted);
    return;
  }

  try {
    await fs.mkdir(path.dirname(absolute), { recursive: true });
    await writeTextAtomic(absolute, desired.contents);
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
  `nori could not write ${absolute}: ${(err as Error).message}. ` +
  "Clear whatever is in the way, or fix the permissions on the directory, and compile again";

const notAFile = (relative: string, absolute: string, detail: string, run: Run) => {
  run.refusals.push({
    path: relative,
    code: "PATH_NOT_A_FILE",
    message: `${absolute} ${detail}, so nori left it alone rather than deleting it`,
  });
};

const removeFile = async (root: string, claimed: CompiledFileRecord, run: Run) => {
  const relative = claimed.path;
  const absolute = path.resolve(root, relative);

  // The writer follows a symlink to what it names, so a link at a claimed path means nori's content
  // is in the target. Deleting the link would take the user's link and orphan the content.
  const link = await fs.lstat(absolute).catch(() => undefined);
  if (link?.isSymbolicLink() === true) {
    notAFile(relative, absolute, "is a symlink rather than the file nori wrote", run);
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
    notAFile(relative, absolute, "is a directory rather than the file nori wrote", run);
    run.records.push(claimed);
    return;
  }

  if (disk.kind === "file" && hashBytes(disk.bytes) !== claimed.sha256) {
    run.kept.push({
      path: relative,
      message:
        `${absolute} has been edited since nori wrote it, so it was not deleted. It is yours now; ` +
        "nori has stopped tracking it",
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
    notAFile(relative, absolute, "is no longer the file nori wrote", run);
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
 * cannot be handed back — leaving unclaimed sentinels behind would make nori refuse the file for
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
      message: `${absolute} is a directory, so nori could not write its blocks into it`,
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
          `${absolute}: the block for "${layer}" has been edited since nori wrote it, so the ` +
          `file was left alone. Promote the change into that layer, or discard it, and compile again`,
      });
      refused = true;
    }
  }
  // Every block on disk, not only the ones a layer currently wants. The region is rewritten as a
  // unit, so a block nori has no claim for would simply vanish — and the manifest is gitignored
  // while the instruction file is not, so a fresh clone is exactly the state where every block is
  // present and no claim is.
  for (const layer of onDisk.keys()) {
    if (!claims.has(layer)) {
      run.refusals.push({
        path: relative,
        code: "BLOCK_UNMANAGED",
        message:
          `${absolute} already carries a block for "${layer}" that nori has no record of ` +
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

  // Nothing but nori's blocks was ever in this file, so taking them out takes the file with them.
  // Deciding from the result rather than from a "nori created this" flag means the manifest cannot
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

/**
 * Brings a project folder to the compiled output `request` describes, and records what it did.
 *
 * Called with nothing wanted, this *is* `clear`: removal is not a separate code path, so the two
 * cannot come to disagree about which files nori considers its own.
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

  const claimedFiles = new Map<string, CompiledFileRecord>();
  const claimedBlocks = new Map<string, Map<string, BlockClaim>>();
  for (const record of previous?.files ?? []) {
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
    deleted: [],
  };

  // Two layers wanting the same file is spec §6.2's collision, and resolving it belongs to whoever
  // computed the desired set. Writing both here would leave the path in two outcome buckets with
  // two manifest records, and report the second as "already exists and nori did not write it".
  const seen = new Set<string>();
  const duplicated = new Set<string>();
  for (const desired of request.files) {
    if (seen.has(desired.path)) {
      duplicated.add(desired.path);
    }
    seen.add(desired.path);
  }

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
            `more than one layer wants to write ${desired.path}, so nori wrote none of them. ` +
            "Decide which layer owns it before compiling again",
        });
      }
      continue;
    }
    wanted.add(desired.path);
    await applyFile(root, desired, claimedFiles.get(desired.path), run);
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
    layers: [...request.layers],
    agents: [...request.agents],
    files: run.records,
    // A caller that computed no selections erases the record; one that never had the field leaves
    // it alone, since `{...undefined}` is an empty object and would silently discard it.
    selected: request.selected === undefined ? previous?.selected : { ...request.selected },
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
