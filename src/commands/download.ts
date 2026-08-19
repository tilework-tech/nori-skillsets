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

export type DownloadSuccess = {
  ok: true;
  name: string;
  version: string;
  type: UnitType;
  dir: string;
  skipped: boolean;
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

export const downloadUnit = async (
  options: DownloadOptions,
  env: NodeJS.ProcessEnv = process.env,
  fetcher?: Fetcher,
): Promise<DownloadResult> => {
  const parsed = parseDownloadSpec(options.spec);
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
