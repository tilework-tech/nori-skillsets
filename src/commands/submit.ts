import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { resolveCredentials } from "../core/credentials.js";
import {
  checkoutBranch,
  cloneSparse,
  commitAll,
  pushBranch,
  systemGit,
  type GitRunner,
} from "../core/git.js";
import { validateUnitName } from "../core/names.js";
import { readSkillset, type ReadSkillsetFailureCode } from "../core/skillset.js";

export type SubmitFailureCode = ReadSkillsetFailureCode | "NO_REPO" | "GIT_ERROR";

export type SubmitSuccess = {
  ok: true;
  name: string;
  branch: string;
};

export type SubmitFailure = {
  ok: false;
  code: SubmitFailureCode;
  message: string;
  suggestions: string[];
  usage: boolean;
};

export type SubmitResult = SubmitSuccess | SubmitFailure;

export type SubmitOptions = {
  name: string;
};

const DROPPED_DIRS = new Set(["skills", "subagents"]);

const fail = (
  code: SubmitFailureCode,
  message: string,
  usage: boolean,
  suggestions: string[] = [],
): SubmitFailure => ({
  ok: false,
  code,
  message,
  suggestions,
  usage,
});

const copyFiltered = async (src: string, dest: string): Promise<void> => {
  await fs.mkdir(dest, { recursive: true });
  const entries = await fs.readdir(src, { withFileTypes: true });
  for (const entry of entries) {
    if (DROPPED_DIRS.has(entry.name)) continue;
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      await fs.cp(srcPath, destPath, { recursive: true });
    } else {
      await fs.copyFile(srcPath, destPath);
    }
  }
};

export const submitUnit = async (
  options: SubmitOptions,
  env: NodeJS.ProcessEnv = process.env,
  runner: GitRunner = systemGit,
): Promise<SubmitResult> => {
  const nameProblems = validateUnitName(options.name);
  if (nameProblems.length > 0) {
    return fail(
      "INVALID_NAME",
      `${JSON.stringify(options.name)} does not name a unit: ${nameProblems.join("; ")}`,
      true,
    );
  }

  const readResult = await readSkillset(options.name, env);
  if (!readResult.ok) {
    return fail(readResult.code, readResult.message, false, readResult.suggestions);
  }

  const credentials = await resolveCredentials(env);
  if (!credentials.repo) {
    return fail(
      "NO_REPO",
      "no repo URL configured — run `nori-skillsets login --repo <url>` or set NORI_REPO",
      false,
    );
  }

  const branch = `nori/${options.name}`;
  const tmpCheckout = await fs.mkdtemp(path.join(os.tmpdir(), "nori-submit-"));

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

    const repoDest = path.join(tmpCheckout, "skillsets", options.name);
    await copyFiltered(readResult.skillset.dir, repoDest);

    const branchResult = await checkoutBranch({ cwd: tmpCheckout, branch, runner });
    if (!branchResult.ok) {
      return fail("GIT_ERROR", branchResult.message, false);
    }

    const commitResult = await commitAll({
      cwd: tmpCheckout,
      message: `Submit ${options.name}`,
      runner,
    });
    if (!commitResult.ok) {
      return fail("GIT_ERROR", commitResult.message, false);
    }

    const pushResult = await pushBranch({
      cwd: tmpCheckout,
      branch,
      token: credentials.token,
      env,
      runner,
    });
    if (!pushResult.ok) {
      return fail("GIT_ERROR", pushResult.message, false);
    }

    return {
      ok: true,
      name: options.name,
      branch,
    };
  } finally {
    await fs.rm(tmpCheckout, { recursive: true, force: true });
  }
};
