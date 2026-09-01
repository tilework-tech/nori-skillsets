import fs from "node:fs/promises";
import path from "node:path";

import type { UnitType } from "../core/manifest.js";
import { readJsonFile } from "../core/fsutil.js";
import { skillsetDir, skillsetsDir } from "../core/paths.js";
import { verifyShasum, extractTarball } from "../core/archive.js";
import { resolveCredentials } from "../core/credentials.js";
import { parseDownloadSpec, resolveUnit, fetchTarball, type Fetcher } from "../core/registrar.js";

export type DownloadFailureCode =
  | "NOT_LOGGED_IN"
  | "INVALID_NAME"
  | "INVALID_SPEC"
  | "NOT_FOUND"
  | "VERSION_NOT_FOUND"
  | "NO_TARBALL"
  | "NETWORK_ERROR"
  | "HTTP_ERROR"
  | "INTEGRITY_ERROR"
  | "EXTRACT_ERROR";

export type DepRecord = {
  name: string;
  version: string;
  type: UnitType;
};

export type DepProblem = {
  name: string;
  message: string;
};

export type DownloadSuccess = {
  ok: true;
  name: string;
  version: string;
  type: UnitType;
  dir: string;
  skipped: boolean;
  deps?: DepRecord[];
  depProblems?: DepProblem[];
};

export type DownloadFailure = {
  ok: false;
  code: DownloadFailureCode;
  message: string;
  suggestions: string[];
  usage: boolean;
};

export type DownloadResult = DownloadSuccess | DownloadFailure;

export type DownloadOptions = {
  spec: string;
};

const USAGE_CODES: ReadonlySet<string> = new Set(["INVALID_NAME", "INVALID_SPEC"]);

const downloadToCache = async (
  spec: string,
  env: NodeJS.ProcessEnv,
  fetcher?: Fetcher,
): Promise<DownloadResult> => {
  const parsed = parseDownloadSpec(spec);
  if (!parsed.ok) {
    return {
      ok: false,
      code: "INVALID_SPEC",
      message: parsed.message,
      suggestions: [],
      usage: true,
    };
  }

  const resolved = await resolveUnit(parsed.spec, env, fetcher);
  if (!resolved.ok) {
    return {
      ok: false,
      code: resolved.code,
      message: resolved.message,
      suggestions: resolved.suggestions,
      usage: USAGE_CODES.has(resolved.code),
    };
  }

  const dir = skillsetDir(resolved.name, env);

  const existingManifest = await readJsonFile(path.join(dir, "nori.json"));
  if (existingManifest.status === "ok") {
    const existing = existingManifest.value as Record<string, unknown>;
    if (existing.version === resolved.version) {
      return {
        ok: true,
        name: resolved.name,
        version: resolved.version,
        type: resolved.type,
        dir,
        skipped: true,
      };
    }
  }

  const credentials = await resolveCredentials(env);
  const tarballResult = await fetchTarball(resolved.tarballUrl, credentials.token, fetcher);
  if (!tarballResult.ok) {
    return {
      ok: false,
      code: tarballResult.code,
      message: tarballResult.message,
      suggestions: [],
      usage: false,
    };
  }

  if (resolved.shasum) {
    const integrity = verifyShasum(tarballResult.buffer, resolved.shasum);
    if (!integrity.ok) {
      return {
        ok: false,
        code: "INTEGRITY_ERROR",
        message:
          `integrity check failed for ${resolved.name}@${resolved.version}: ` +
          `expected shasum ${integrity.expected}, got ${integrity.actual}`,
        suggestions: [],
        usage: false,
      };
    }
  }

  await fs.mkdir(skillsetsDir(env), { recursive: true });

  if (existingManifest.status === "ok") {
    await fs.rm(dir, { recursive: true, force: true });
  }

  try {
    await extractTarball(tarballResult.buffer, dir);
  } catch (err) {
    await fs.rm(dir, { recursive: true, force: true });
    return {
      ok: false,
      code: "EXTRACT_ERROR",
      message: `failed to extract tarball: ${(err as Error).message}`,
      suggestions: [],
      usage: false,
    };
  }

  return {
    ok: true,
    name: resolved.name,
    version: resolved.version,
    type: resolved.type,
    dir,
    skipped: false,
  };
};

export const downloadUnit = async (
  options: DownloadOptions,
  env: NodeJS.ProcessEnv = process.env,
  fetcher?: Fetcher,
): Promise<DownloadResult> => {
  const result = await downloadToCache(options.spec, env, fetcher);
  if (!result.ok || result.skipped) return result;

  const depResult = await materializeDeps(result.dir, env, fetcher);

  return {
    ...result,
    ...(depResult && { deps: depResult.deps, depProblems: depResult.problems }),
  };
};

// ---------------------------------------------------------------------------
// Dependency materialization
// ---------------------------------------------------------------------------

type Lockfile = {
  lockfileVersion: number;
  resolved?: Record<string, { version: string; sha?: string }>;
};

type DepQueue = {
  name: string;
  version: string;
  kind: "skills" | "subagents";
};

const readLockfile = async (dir: string): Promise<Lockfile | undefined> => {
  const result = await readJsonFile(path.join(dir, "nori.lock"));
  if (result.status !== "ok") return undefined;
  return result.value as Lockfile;
};

const readDependencies = async (
  dir: string,
): Promise<{ skills?: Record<string, string>; subagents?: Record<string, string> } | undefined> => {
  const result = await readJsonFile(path.join(dir, "nori.json"));
  if (result.status !== "ok") return undefined;
  const manifest = result.value as Record<string, unknown>;
  return manifest.dependencies as
    { skills?: Record<string, string>; subagents?: Record<string, string> } | undefined;
};

const materializeDeps = async (
  rootDir: string,
  env: NodeJS.ProcessEnv,
  fetcher?: Fetcher,
): Promise<{ deps: DepRecord[]; problems: DepProblem[] } | undefined> => {
  const rootDeps = await readDependencies(rootDir);
  if (!rootDeps) return undefined;

  const hasSkills = rootDeps.skills && Object.keys(rootDeps.skills).length > 0;
  const hasSubagents = rootDeps.subagents && Object.keys(rootDeps.subagents).length > 0;
  if (!hasSkills && !hasSubagents) return undefined;

  const lockfile = await readLockfile(rootDir);

  const deps: DepRecord[] = [];
  const problems: DepProblem[] = [];
  const visited = new Set<string>();

  const queue: DepQueue[] = [];

  const enqueue = (
    floors: Record<string, string>,
    kind: "skills" | "subagents",
    lock?: Lockfile,
  ) => {
    for (const [name, floor] of Object.entries(floors)) {
      const lockKey = `${kind}/${name}`;
      const lockedVersion = lock?.resolved?.[lockKey]?.version;
      queue.push({ name, version: lockedVersion ?? floor, kind });
    }
  };

  if (rootDeps.skills) enqueue(rootDeps.skills, "skills", lockfile);
  if (rootDeps.subagents) enqueue(rootDeps.subagents, "subagents", lockfile);

  while (queue.length > 0) {
    const item = queue.shift()!;
    const key = `${item.kind}/${item.name}@${item.version}`;
    if (visited.has(key)) continue;
    visited.add(key);

    const depResult = await downloadToCache(`${item.name}@${item.version}`, env, fetcher);

    if (!depResult.ok) {
      problems.push({ name: item.name, message: depResult.message });
      continue;
    }

    const depType: UnitType = item.kind === "skills" ? "skill" : "subagent";
    deps.push({ name: item.name, version: depResult.version, type: depType });

    const targetDir = path.join(rootDir, item.kind, item.name);
    await fs.mkdir(path.dirname(targetDir), { recursive: true });
    await fs.cp(depResult.dir, targetDir, { recursive: true });

    const transitiveDeps = await readDependencies(depResult.dir);
    if (transitiveDeps) {
      if (transitiveDeps.skills) enqueue(transitiveDeps.skills, "skills");
      if (transitiveDeps.subagents) enqueue(transitiveDeps.subagents, "subagents");
    }
  }

  if (deps.length === 0 && problems.length === 0) return undefined;
  return { deps, problems };
};
