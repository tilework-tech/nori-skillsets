import fs from "node:fs/promises";
import path from "node:path";

import type { UnitType } from "../core/manifest.js";
import { readJsonFile } from "../core/fsutil.js";
import { skillsetDir, skillsetsDir } from "../core/paths.js";
import { extractTarball } from "../core/archive.js";
import {
  parseDownloadSpec,
  resolveUnit,
  fetchArchive,
  fetchUnitDeps,
  type Fetcher,
} from "../core/registrar.js";

export type DownloadFailureCode =
  | "NOT_LOGGED_IN"
  | "INVALID_NAME"
  | "INVALID_SPEC"
  | "NOT_FOUND"
  | "VERSION_NOT_FOUND"
  | "NETWORK_ERROR"
  | "HTTP_ERROR"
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

  const archiveResult = await fetchArchive(
    resolved.type,
    resolved.name,
    resolved.version,
    env,
    fetcher,
  );
  if (!archiveResult.ok) {
    return {
      ok: false,
      code: archiveResult.code,
      message: archiveResult.message,
      suggestions: [],
      usage: false,
    };
  }

  await fs.mkdir(skillsetsDir(env), { recursive: true });

  if (existingManifest.status === "ok") {
    await fs.rm(dir, { recursive: true, force: true });
  }

  try {
    await extractTarball(archiveResult.buffer, dir);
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

  const depResult = await materializeDeps(result.type, result.name, result.dir, env, fetcher);

  return {
    ...result,
    ...(depResult && { deps: depResult.deps, depProblems: depResult.problems }),
  };
};

// ---------------------------------------------------------------------------
// Dependency materialization (server-side resolution via /deps endpoint)
// ---------------------------------------------------------------------------

const depKindDir = (type: string): "skills" | "subagents" | undefined => {
  if (type === "skill") return "skills";
  if (type === "subagent") return "subagents";
  return undefined;
};

const materializeDeps = async (
  rootType: UnitType,
  rootName: string,
  rootDir: string,
  env: NodeJS.ProcessEnv,
  fetcher?: Fetcher,
): Promise<{ deps: DepRecord[]; problems: DepProblem[] } | undefined> => {
  const depsResult = await fetchUnitDeps(rootType, rootName, env, fetcher);
  if (!depsResult.ok) return undefined;

  const entries = depsResult.dependencies.filter((d) => d.type != null && d.name != null);
  if (entries.length === 0) return undefined;

  const deps: DepRecord[] = [];
  const problems: DepProblem[] = [];
  const visited = new Set<string>();

  for (const entry of entries) {
    const name = entry.name!;
    const type = entry.type!;
    const version = entry.version ?? entry.floor ?? "latest";
    const key = `${type}/${name}@${version}`;
    if (visited.has(key)) continue;
    visited.add(key);

    const spec = version === "latest" ? name : `${name}@${version}`;
    const depResult = await downloadToCache(spec, env, fetcher);

    if (!depResult.ok) {
      problems.push({ name, message: depResult.message });
      continue;
    }

    const depType = depResult.type;
    deps.push({ name, version: depResult.version, type: depType });

    const kindDir = depKindDir(type);
    if (kindDir) {
      const targetDir = path.join(rootDir, kindDir, name);
      await fs.mkdir(path.dirname(targetDir), { recursive: true });
      await fs.cp(depResult.dir, targetDir, { recursive: true });
    }
  }

  if (deps.length === 0 && problems.length === 0) return undefined;
  return { deps, problems };
};
