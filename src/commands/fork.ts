/**
 * `fork` — copy a cache entry under a new name, so it can be changed without touching the original.
 *
 * Spec §9 lists `fork` under "local, no remote" beside `new` and `init`, and the older spec this one
 * supersedes puts "a user can fork an existing skillset" in its local-only list. §5.1's "forked
 * download" is a property of `submit`, not a second verb wearing the same name.
 *
 * The fork inherits the source's content and nothing that identifies the source. `version` restarts
 * because §3.1 defines it as "the version this will publish as" and the fork has published nothing —
 * inheriting `2.7.3` would make the first tag in a brand-new unit's series assert a history that
 * never existed. `owner` is dropped because §3.1 sets it once at creation, and a fork is a creation;
 * carrying it would attribute the new unit to whoever wrote the old one. Nothing records where the
 * fork came from: a provenance pointer needs an immutable id to stay honest, and a local cache entry
 * has no commit sha until `download` writes one.
 */

import fs from "node:fs/promises";
import path from "node:path";

import { MANIFEST_FILE } from "./list.js";
import { DEFAULT_VERSION } from "./new.js";
import { readJsonFile, writeJsonAtomic } from "../core/fsutil.js";
import { parseManifest } from "../core/manifest.js";
import { validateUnitName } from "../core/names.js";
import { skillsetDir, skillsetsDir } from "../core/paths.js";
import { cachedNames } from "../core/skillset.js";
import { nearestMatches } from "../core/suggest.js";

/** Fields that describe the source rather than the content, and so do not survive a fork. */
const DROPPED_FIELDS = ["owner"] as const;

export type ForkFailureCode =
  "INVALID_NAME" | "SOURCE_NOT_FOUND" | "SOURCE_INVALID" | "INVALID_MANIFEST" | "ALREADY_EXISTS";

export type ForkOptions = {
  source: string;
  name: string;
  /** Exact version for the copy. Omit to start a fresh series at `DEFAULT_VERSION`. */
  version?: string;
};

export type ForkSuccess = {
  ok: true;
  name: string;
  dir: string;
  version: string;
  source: string;
  sourceVersion: string;
  /** Manifest fields the source carried that the fork does not, so the loss is never silent. */
  dropped: Array<string>;
};

export type ForkFailure = {
  ok: false;
  code: ForkFailureCode;
  message: string;
  suggestions: Array<string>;
  /** True when the CLI could have rejected this input before running anything. */
  usage: boolean;
};

export type ForkResult = ForkSuccess | ForkFailure;

const failure = (
  code: ForkFailureCode,
  message: string,
  suggestions: Array<string> = [],
  usage = false,
): ForkFailure => ({ ok: false, code, message, suggestions, usage });

const rejectedName = (name: string, problems: Array<string>): ForkFailure =>
  failure(
    "INVALID_NAME",
    `${JSON.stringify(name)} does not name a skillset: ${problems.join("; ")}`,
    [],
    true,
  );

export const forkSkillset = async (
  options: ForkOptions,
  env: NodeJS.ProcessEnv = process.env,
): Promise<ForkResult> => {
  // Both names are checked before anything is read, so a run that cannot possibly finish has not
  // yet touched the cache.
  const nameProblems = validateUnitName(options.name);
  if (nameProblems.length > 0) {
    return rejectedName(options.name, nameProblems);
  }
  const sourceProblems = validateUnitName(options.source);
  if (sourceProblems.length > 0) {
    return rejectedName(options.source, sourceProblems);
  }

  const sourceDir = skillsetDir(options.source, env);
  const sourceManifest = path.join(sourceDir, MANIFEST_FILE);
  const read = await readJsonFile(sourceManifest);

  if (read.status === "absent") {
    return failure(
      "SOURCE_NOT_FOUND",
      `no skillset named ${JSON.stringify(options.source)} in ${skillsetsDir(env)}`,
      nearestMatches(options.source, await cachedNames(env)),
    );
  }
  // A manifest nori cannot read is a refusal rather than a copy that keeps the source's name, which
  // is the defect v1 shipped. The one action that helps is opening the file, so the message says so.
  if (read.status !== "ok") {
    return failure(
      "SOURCE_INVALID",
      `${sourceManifest} could not be read: ${read.message}. ` +
        `Run \`nori-skillsets edit ${options.source}\` to open the skillset and fix it`,
    );
  }
  const parsedSource = parseManifest(read.value);
  if (!parsedSource.ok) {
    return failure(
      "SOURCE_INVALID",
      `${sourceManifest} is not a valid manifest:\n${parsedSource.message}\n` +
        `Run \`nori-skillsets edit ${options.source}\` to open the skillset and fix it`,
    );
  }

  const sourceVersion = parsedSource.value.version;
  const draft: Record<string, unknown> = {
    ...parsedSource.value,
    name: options.name,
    version: options.version ?? DEFAULT_VERSION,
  };
  const dropped = DROPPED_FIELDS.filter((field) => draft[field] !== undefined);
  for (const field of dropped) {
    delete draft[field];
  }

  const parsedFork = parseManifest(draft);
  if (!parsedFork.ok) {
    return failure("INVALID_MANIFEST", parsedFork.message);
  }

  const dir = skillsetDir(options.name, env);
  await fs.mkdir(path.dirname(dir), { recursive: true });
  try {
    // Non-recursive, so the OS reports EEXIST atomically: two concurrent forks cannot both conclude
    // the name was free, and a name taken by a plain file is covered by the same answer. It is also
    // the guard `fs.cp` cannot be: `force` defaults to true, so an unguarded copy silently merges.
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

  try {
    // `verbatimSymlinks` because the default rewrites a relative link into an absolute one pointing
    // back into the source. `force: false` is not the no-clobber guard — the claim above already
    // guarantees an empty destination — but `force` defaults to true, and a copy into a directory
    // this run just created should refuse rather than merge if that assumption ever stops holding.
    // Copying rather than round-tripping through `readSkillset` is what keeps binaries and symlinks:
    // a fork that lost them would differ from its source in ways nobody asked for.
    await fs.cp(sourceDir, dir, { recursive: true, verbatimSymlinks: true, force: false });
    await writeJsonAtomic(path.join(dir, MANIFEST_FILE), draft);
  } catch (err) {
    // An abandoned entry makes the obvious retry fail with `ALREADY_EXISTS` on a directory the user
    // never chose to create, so the claim is released before the error escapes.
    await fs.rm(dir, { recursive: true, force: true });
    throw err;
  }

  return {
    ok: true,
    name: options.name,
    dir,
    version: parsedFork.value.version,
    source: options.source,
    sourceVersion,
    dropped: [...dropped],
  };
};
