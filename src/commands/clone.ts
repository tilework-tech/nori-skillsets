import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import type { UnitType } from "../core/manifest.js";
import { resolveCredentials } from "../core/credentials.js";
import { cloneSparse, sparseCheckoutAdd, type GitRunner, systemGit } from "../core/git.js";
import { readJsonFile } from "../core/fsutil.js";
import { validateUnitName } from "../core/names.js";
import { skillsetDir, skillsetsDir } from "../core/paths.js";
import { resolveUnit, type Fetcher } from "../core/registrar.js";

export type CloneFailureCode =
  | "NO_REPO"
  | "NOT_LOGGED_IN"
  | "INVALID_NAME"
  | "GIT_ERROR"
  | "UNIT_NOT_FOUND"
  | "DESTINATION_EXISTS";

export type CloneSuccess = {
  ok: true;
  name: string;
  type: UnitType;
  dest: string;
  deps: string[];
};

export type CloneFailure = {
  ok: false;
  code: CloneFailureCode;
  message: string;
  suggestions: string[];
  usage: boolean;
};

export type CloneResult = CloneSuccess | CloneFailure;

export type CloneOptions = {
  name: string;
};

const UNIT_TYPE_DIRS: Array<{ type: UnitType; dir: string }> = [
  { type: "skillset", dir: "skillsets" },
  { type: "skill", dir: "skills" },
  { type: "subagent", dir: "subagents" },
];

const probeUnitType = async (
  checkoutDir: string,
  name: string,
): Promise<{ type: UnitType; dir: string } | undefined> => {
  for (const entry of UNIT_TYPE_DIRS) {
    const unitDir = path.join(checkoutDir, entry.dir, name);
    try {
      await fs.access(unitDir);
      return { type: entry.type, dir: entry.dir };
    } catch {
      continue;
    }
  }
  return undefined;
};

type DepEntry = { type: UnitType; name: string };

const depTypeFor = (key: string): UnitType | undefined =>
  key === "skills" ? "skill" : key === "subagents" ? "subagent" : undefined;

const dirForType = (type: UnitType): string | undefined =>
  UNIT_TYPE_DIRS.find((e) => e.type === type)?.dir;

const readDepsFromManifest = async (
  checkoutDir: string,
  type: UnitType,
  name: string,
): Promise<DepEntry[]> => {
  const typeDir = dirForType(type);
  if (!typeDir) return [];

  const manifestPath = path.join(checkoutDir, typeDir, name, "nori.json");
  const read = await readJsonFile(manifestPath);
  if (read.status !== "ok") return [];

  const manifest = read.value as Record<string, unknown>;
  const dependencies = manifest.dependencies as Record<string, Record<string, string>> | undefined;

  if (!dependencies) return [];

  const result: DepEntry[] = [];
  for (const [depTypeKey, depMap] of Object.entries(dependencies)) {
    const depType = depTypeFor(depTypeKey);
    if (!depType) continue;

    for (const depName of Object.keys(depMap)) {
      const problems = validateUnitName(depName);
      if (problems.length === 0) {
        result.push({ type: depType, name: depName });
      }
    }
  }
  return result;
};

const fail = (code: CloneFailureCode, message: string, usage: boolean): CloneFailure => ({
  ok: false,
  code,
  message,
  suggestions: [],
  usage,
});

export const cloneUnit = async (
  options: CloneOptions,
  env: NodeJS.ProcessEnv = process.env,
  runner: GitRunner = systemGit,
  fetcher?: Fetcher,
): Promise<CloneResult> => {
  const nameProblems = validateUnitName(options.name);
  if (nameProblems.length > 0) {
    return fail(
      "INVALID_NAME",
      `${JSON.stringify(options.name)} does not name a unit: ${nameProblems.join("; ")}`,
      true,
    );
  }

  const credentials = await resolveCredentials(env);
  let repoUrl = credentials.repo;

  if (!repoUrl && credentials.registrar && credentials.token) {
    const resolution = await resolveUnit({ name: options.name, version: undefined }, env, fetcher);
    if (resolution.ok && resolution.clone?.url) {
      repoUrl = resolution.clone.url;
    }
  }

  if (!repoUrl) {
    return fail(
      "NO_REPO",
      "no repo URL — set NORI_REPO or ensure the registrar has a clone URL for this unit",
      false,
    );
  }

  const dest = skillsetDir(options.name, env);

  try {
    await fs.access(dest);
    return fail(
      "DESTINATION_EXISTS",
      `${dest} already exists — remove it first or use download instead`,
      false,
    );
  } catch {
    // expected: dest should not exist
  }

  const tmpCheckout = await fs.mkdtemp(path.join(os.tmpdir(), "nori-clone-"));

  try {
    const initialPaths = UNIT_TYPE_DIRS.map((e) => `${e.dir}/${options.name}`);

    const cloneResult = await cloneSparse({
      repoUrl,
      dest: tmpCheckout,
      paths: initialPaths,
      token: credentials.token,
      env,
      runner,
    });

    if (!cloneResult.ok) {
      return fail("GIT_ERROR", cloneResult.message, false);
    }

    const found = await probeUnitType(tmpCheckout, options.name);
    if (!found) {
      return fail(
        "UNIT_NOT_FOUND",
        `${JSON.stringify(options.name)} was not found in the repository under ` +
          `skillsets/, skills/, or subagents/`,
        false,
      );
    }

    const seen = new Set<string>([`${found.type}:${options.name}`]);
    const allDeps: DepEntry[] = [];
    let frontier = await readDepsFromManifest(tmpCheckout, found.type, options.name);

    while (frontier.length > 0) {
      const newPaths: string[] = [];
      const nextFrontier: DepEntry[] = [];

      for (const dep of frontier) {
        const key = `${dep.type}:${dep.name}`;
        if (seen.has(key)) continue;
        seen.add(key);
        allDeps.push(dep);

        const depDir = dirForType(dep.type);
        if (depDir) {
          newPaths.push(`${depDir}/${dep.name}`);
        }
      }

      if (newPaths.length > 0) {
        const addResult = await sparseCheckoutAdd({
          repoDir: tmpCheckout,
          paths: newPaths,
          runner,
        });

        if (!addResult.ok) {
          return fail(
            "GIT_ERROR",
            `failed to expand checkout for deps: ${addResult.message}`,
            false,
          );
        }

        for (const dep of frontier) {
          if (!seen.has(`${dep.type}:${dep.name}:scanned`)) {
            seen.add(`${dep.type}:${dep.name}:scanned`);
            const depDeps = await readDepsFromManifest(tmpCheckout, dep.type, dep.name);
            nextFrontier.push(...depDeps);
          }
        }
      }

      frontier = nextFrontier;
    }

    await fs.mkdir(skillsetsDir(env), { recursive: true });

    const unitSource = path.join(tmpCheckout, found.dir, options.name);
    await fs.cp(unitSource, dest, { recursive: true });

    return {
      ok: true,
      name: options.name,
      type: found.type,
      dest,
      deps: allDeps.map((d) => d.name),
    };
  } finally {
    await fs.rm(tmpCheckout, { recursive: true, force: true });
  }
};
