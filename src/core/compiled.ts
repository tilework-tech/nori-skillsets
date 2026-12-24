import fs from "node:fs/promises";
import path from "node:path";

import { z } from "zod";

import { parseManifest } from "./manifest.js";
import type { Skillset } from "./skillset.js";

import { readJsonFile, writeJsonAtomic } from "./fsutil.js";
import { compiledManifestPath, compiledStateDir, staysInsideProject } from "./paths.js";

/**
 * The manifest schema this version writes and is the highest it will read.
 *
 * npm, Terraform and pnpm all converge on the same rule and it is adopted here: refuse a newer
 * version outright, read an older one, and ignore unknown fields within a supported version. npm
 * bumped `lockfileVersion` to 4 specifically so older clients would abort rather than guess.
 */
export const COMPILED_MANIFEST_VERSION = 5;

/**
 * The version written when a manifest holds no binary file, which version 3 clients can still
 * read. Version 4 added binary skill files (`binary` records and base64 snapshot files): a version
 * 3 client would read their saved bytes as text and overwrite the files with it, so a manifest
 * holding any declares version 4 and older clients refuse it as too new.
 */
export const TEXT_MANIFEST_VERSION = 3;

/**
 * The version written when a manifest holds binary files but no pinned layer. Version 5 added
 * pinned layers: a version 4 client refreshing one would read its latest release and drop the pin,
 * so a manifest holding one declares version 5 and older clients refuse it as too new.
 */
export const BINARY_MANIFEST_VERSION = 4;

const layerSchema = z.strictObject({
  name: z.string().min(1),
  version: z.string().min(1),
  /** The commit the layer was resolved at. A tag can be force-moved; a commit cannot. */
  sha: z.string().min(1).optional(),
  mode: z.enum(["local", "published"]).optional(),
  /**
   * Where this layer is read from, when that is not the project's own repository. Version 3 added
   * it, so a client that cannot read it refuses the manifest as too new instead of as damaged.
   */
  repository: z.string().min(1).optional(),
  /** Selected as `name@version`: refreshes read that exact release instead of the latest. */
  pinned: z.literal(true).optional(),
});

/**
 * One path nori-skillsets wrote, and the digest of what it wrote there.
 *
 * `block` names the layer whose managed block this record covers, which is what makes drift
 * detection per-layer inside a shared file rather than per-file. `style` is carried because
 * removing a block needs to find its sentinels in a file no layer wants any more, and by then
 * nothing else knows which comment syntax that file uses.
 */
const fileSchema = z.strictObject({
  path: z.string().min(1),
  sha256: z.string().min(1),
  layer: z.string().min(1),
  block: z.string().min(1).optional(),
  style: z.enum(["html", "hash"]).optional(),
  mergeKey: z.string().min(1).optional(),
  /** The file is binary: its digest is of the exact bytes, without line-ending normalisation. */
  binary: z.literal(true).optional(),
});

/**
 * `looseObject` at the top level, `strictObject` inside.
 *
 * Two clients sharing a folder is ordinary — a newer CLI in one shell, an older one in another —
 * and a client that stripped the fields it did not recognise would make every read-modify-write
 * silently destructive. The records themselves are machine-written from a fixed shape, so an
 * unexpected key there is a bug rather than a version difference.
 */
const sourceFileSchema = z.object({
  relative: z.string(),
  contents: z.string(),
  encoding: z.literal("base64").optional(),
  executable: z.literal(true).optional(),
});
const sourceUnitSchema = z.object({
  name: z.string(),
  version: z.string().optional(),
  files: z.array(sourceFileSchema),
});
const sourceShape = z.object({
  name: z.string(),
  dir: z.string(),
  manifest: z.custom((value) => parseManifest(value).ok),
  instructions: z.string().optional(),
  skills: z.array(sourceUnitSchema),
  subagents: z.array(sourceUnitSchema),
  commands: z.array(sourceFileSchema),
  hooks: z.record(z.string(), z.unknown()).optional(),
  problems: z.array(z.string()),
});
const snapshotSchema = z.custom<Skillset>((value) => sourceShape.safeParse(value).success);

const compiledManifestSchema = z.looseObject({
  manifestVersion: z.number().int().positive(),
  repository: z.string().min(1).optional(),
  snapshots: z.record(z.string(), snapshotSchema).optional(),
  layers: z.array(layerSchema),
  agents: z.array(z.string()),
  files: z.array(fileSchema),
  /**
   * The recorded files nori-skillsets made executable, so a release that drops the bit can take it
   * back without touching one somebody set by hand. Kept here and not on the strict file records,
   * because earlier clients preserve an unknown top-level field but refuse an unknown record field.
   */
  executables: z.array(z.string().min(1)).optional(),
});

export type CompiledManifest = z.infer<typeof compiledManifestSchema>;
export type CompiledLayer = z.infer<typeof layerSchema>;
export type CompiledFileRecord = z.infer<typeof fileSchema>;

export type CompiledManifestFailureCode =
  "MANIFEST_UNREADABLE" | "MANIFEST_UNPARSEABLE" | "MANIFEST_INVALID" | "MANIFEST_TOO_NEW";

/**
 * `status` rather than `ok`, because a project nobody has compiled into is a normal state and not
 * a failure. Callers that treated it as one would report a problem on every first run.
 */
export type CompiledManifestLoad =
  | { status: "ok"; manifest: CompiledManifest }
  | { status: "absent" }
  | { status: "failed"; code: CompiledManifestFailureCode; message: string };

/** The version a document declares, before anything else about its shape is trusted. */
const declaredVersion = (value: unknown): number | undefined => {
  if (typeof value !== "object" || value === null) {
    return undefined;
  }
  const version = (value as { manifestVersion?: unknown }).manifestVersion;
  return typeof version === "number" ? version : undefined;
};

/**
 * Reads the manifest, and never writes.
 *
 * The version is checked before the shape is, because a manifest from a newer client will usually
 * also fail this version's schema — and reporting that as corruption sends the reader to delete a
 * file when the remedy is to upgrade. A file that cannot be understood is left exactly as it is;
 * quietly replacing it with an empty one would make nori-skillsets forget every file it had claimed and then
 * refuse to touch any of them.
 */
export const loadCompiledManifest = async (root: string): Promise<CompiledManifestLoad> => {
  const file = compiledManifestPath(root);
  if (!(await staysInsideProject(root, file)))
    return {
      status: "failed",
      code: "MANIFEST_UNREADABLE",
      message:
        "Project ownership state resolves outside the project; restore its local path before continuing",
    };
  const read = await readJsonFile(file);

  if (read.status === "absent") {
    return { status: "absent" };
  }
  if (read.status === "unreadable") {
    return { status: "failed", code: "MANIFEST_UNREADABLE", message: read.message };
  }
  if (read.status === "unparseable") {
    return { status: "failed", code: "MANIFEST_UNPARSEABLE", message: read.message };
  }

  const version = declaredVersion(read.value);
  if (version !== undefined && version > COMPILED_MANIFEST_VERSION) {
    return {
      status: "failed",
      code: "MANIFEST_TOO_NEW",
      message:
        `${file} was written by a newer nori-skillsets: it declares manifestVersion ${version}, and this ` +
        `version understands ${COMPILED_MANIFEST_VERSION}. Upgrade nori-skillsets to read it`,
    };
  }

  const parsed = compiledManifestSchema.safeParse(read.value);
  if (!parsed.success) {
    return {
      status: "failed",
      code: "MANIFEST_INVALID",
      message: `${file} is not a valid compiled manifest:\n${z.prettifyError(parsed.error)}`,
    };
  }

  return { status: "ok", manifest: parsed.data };
};

/** Whether a manifest records or snapshots any binary file, which needs version 4 or later to read back. */
const carriesBinary = (manifest: CompiledManifest): boolean =>
  manifest.files.some((record) => record.binary === true) ||
  Object.values(manifest.snapshots ?? {}).some((snapshot) =>
    [...snapshot.skills, ...snapshot.subagents]
      .flatMap((unit) => unit.files)
      .concat(snapshot.commands)
      .some((file) => file.encoding !== undefined),
  );

/**
 * Replaces the manifest, and makes the state directory ignore itself.
 *
 * The declared version is decided here from what the manifest holds, not by the caller: the lowest
 * version that can read it back, so a folder without binary files or pinned layers stays readable by
 * older clients.
 *
 * The `.gitignore` is written with an exclusive create rather than a plain write, so the user can
 * add their own lines to it and keep them. Ignoring nori-skillsets' state from inside its own directory is
 * what pytest, mypy, husky and Next.js all do; appending to the user's root `.gitignore` instead is
 * the thing there is a standing complaint thread about — and the compiled output still needs a
 * block in that file, which is a separate decision belonging to whoever computes it.
 */
export const saveCompiledManifest = async (
  root: string,
  manifest: CompiledManifest,
): Promise<void> => {
  // `z.infer` erases refinements, so a record carrying an empty layer name type-checks. Writing one
  // means the *next* load fails its own schema and every later compile in the folder aborts before
  // touching anything — a wedge nothing but deleting the file by hand can undo. Checking here puts
  // the failure at the caller that built the bad record instead.
  const checked = compiledManifestSchema.safeParse(manifest);
  if (!checked.success) {
    throw new Error(
      `refusing to write a compiled manifest this version could not read back:\n` +
        z.prettifyError(checked.error),
    );
  }

  if (!(await staysInsideProject(root, compiledManifestPath(root))))
    throw new Error("Refusing to write ownership state outside the project");
  const dir = compiledStateDir(root);
  await fs.mkdir(dir, { recursive: true });

  try {
    await fs.writeFile(path.join(dir, ".gitignore"), "*\n", { encoding: "utf8", flag: "wx" });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EEXIST") {
      throw err;
    }
  }

  await writeJsonAtomic(compiledManifestPath(root), {
    ...manifest,
    manifestVersion: manifest.layers.some((layer) => layer.pinned === true)
      ? COMPILED_MANIFEST_VERSION
      : carriesBinary(manifest)
        ? BINARY_MANIFEST_VERSION
        : TEXT_MANIFEST_VERSION,
  });
};
