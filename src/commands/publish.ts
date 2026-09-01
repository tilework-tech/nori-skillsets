import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { resolveCredentials } from "../core/credentials.js";
import { cloneSparse, commitAll, pushBranch, systemGit, type GitRunner } from "../core/git.js";
import { parseManifest, type Manifest } from "../core/manifest.js";
import { validateUnitName } from "../core/names.js";
import { resolveForPublish, requestTag, type Fetcher } from "../core/registrar.js";

export type PublishFailureCode =
  | "INVALID_NAME"
  | "NO_REPO"
  | "GIT_ERROR"
  | "MANIFEST_NOT_FOUND"
  | "MANIFEST_INVALID"
  | "RESOLVE_FAILED"
  | "TAG_FAILED";

export type PublishSuccess = {
  ok: true;
  name: string;
  version: string;
  tag: string;
};

export type PublishFailure = {
  ok: false;
  code: PublishFailureCode;
  message: string;
  suggestions: string[];
  usage: boolean;
};

export type PublishResult = PublishSuccess | PublishFailure;

export type PublishOptions = {
  name: string;
};

const fail = (
  code: PublishFailureCode,
  message: string,
  usage: boolean,
  suggestions: string[] = [],
): PublishFailure => ({
  ok: false,
  code,
  message,
  suggestions,
  usage,
});

const readManifestFromClone = async (
  cloneDir: string,
  name: string,
): Promise<
  { ok: true; manifest: Manifest } | { ok: false; code: PublishFailureCode; message: string }
> => {
  const manifestPath = path.join(cloneDir, "skillsets", name, "nori.json");
  let raw: string;
  try {
    raw = await fs.readFile(manifestPath, "utf8");
  } catch {
    return {
      ok: false,
      code: "MANIFEST_NOT_FOUND",
      message: `${name} does not have a nori.json on main — submit and merge it first`,
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {
      ok: false,
      code: "MANIFEST_INVALID",
      message: `${name}/nori.json on main is not valid JSON`,
    };
  }

  const result = parseManifest(parsed);
  if (!result.ok) {
    return {
      ok: false,
      code: "MANIFEST_INVALID",
      message: `${name}/nori.json on main is invalid: ${result.message}`,
    };
  }

  return { ok: true, manifest: result.value };
};

const formatLockfile = (
  unit: string,
  version: string,
  resolved: Record<string, { version: string; sha: string }>,
): string => JSON.stringify({ lockfileVersion: 1, unit, version, resolved }, null, 2) + "\n";

export const publishUnit = async (
  options: PublishOptions,
  env: NodeJS.ProcessEnv = process.env,
  runner: GitRunner = systemGit,
  fetcher: Fetcher = fetch,
): Promise<PublishResult> => {
  const nameProblems = validateUnitName(options.name);
  if (nameProblems.length > 0) {
    return fail(
      "INVALID_NAME",
      `${JSON.stringify(options.name)} does not name a unit: ${nameProblems.join("; ")}`,
      true,
    );
  }

  const credentials = await resolveCredentials(env);
  if (!credentials.repo) {
    return fail(
      "NO_REPO",
      "no repo URL configured — run `nori-skillsets login --repo <url>` or set NORI_REPO",
      false,
    );
  }

  const tmpCheckout = await fs.mkdtemp(path.join(os.tmpdir(), "nori-publish-"));

  try {
    const cloneResult = await cloneSparse({
      repoUrl: credentials.repo,
      dest: tmpCheckout,
      paths: [`skillsets/${options.name}`],
      token: credentials.token,
      env,
      runner,
    });

    if (!cloneResult.ok) {
      return fail("GIT_ERROR", cloneResult.message, false);
    }

    const manifestResult = await readManifestFromClone(tmpCheckout, options.name);
    if (!manifestResult.ok) {
      return fail(manifestResult.code, manifestResult.message, false);
    }

    const { manifest } = manifestResult;
    const unitPath = `skillsets/${options.name}`;
    const version = manifest.version;

    const resolveResult = await resolveForPublish(
      {
        unit: unitPath,
        version,
        dependencies: manifest.dependencies,
      },
      env,
      fetcher,
    );

    if (!resolveResult.ok) {
      return fail("RESOLVE_FAILED", resolveResult.message, false);
    }

    const lockContent = formatLockfile(unitPath, version, resolveResult.resolved);
    await fs.writeFile(path.join(tmpCheckout, unitPath, "nori.lock"), lockContent, "utf8");

    const commitResult = await commitAll({
      cwd: tmpCheckout,
      message: `Publish ${options.name}@${version}`,
      runner,
    });
    if (!commitResult.ok) {
      return fail("GIT_ERROR", commitResult.message, false);
    }

    const pushResult = await pushBranch({
      cwd: tmpCheckout,
      branch: "main",
      token: credentials.token,
      env,
      runner,
    });
    if (!pushResult.ok) {
      return fail("GIT_ERROR", pushResult.message, false);
    }

    const tagResult = await requestTag({ unit: unitPath, version }, env, fetcher);
    if (!tagResult.ok) {
      return fail("TAG_FAILED", tagResult.message, false);
    }

    const tag = `${unitPath}@${version}`;

    return {
      ok: true,
      name: options.name,
      version,
      tag,
    };
  } finally {
    await fs.rm(tmpCheckout, { recursive: true, force: true });
  }
};
