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
import { readSkillset, type ReadSkillsetFailureCode, type SkillsetUnit } from "../core/skillset.js";
import { resolveUnit, type Fetcher } from "../core/registrar.js";

export type PromoteFailureCode =
  ReadSkillsetFailureCode | "UNIT_NOT_FOUND" | "NO_REPO" | "NOT_LOGGED_IN" | "GIT_ERROR";

export type PromoteSuccess = {
  ok: true;
  name: string;
  skillset: string;
  type: "skill" | "subagent";
  branch: string;
};

export type PromoteFailure = {
  ok: false;
  code: PromoteFailureCode;
  message: string;
  suggestions: string[];
  usage: boolean;
};

export type PromoteResult = PromoteSuccess | PromoteFailure;

export type PromoteOptions = {
  skillset: string;
  unit: string;
};

const fail = (
  code: PromoteFailureCode,
  message: string,
  usage: boolean,
  suggestions: string[] = [],
): PromoteFailure => ({
  ok: false,
  code,
  message,
  suggestions,
  usage,
});

const findInlined = (
  skills: ReadonlyArray<SkillsetUnit>,
  subagents: ReadonlyArray<SkillsetUnit>,
  name: string,
):
  | { unit: SkillsetUnit; type: "skill" | "subagent"; sourceDir: string; targetDir: string }
  | undefined => {
  const skill = skills.find((u) => u.name === name && u.origin === "inlined");
  if (skill) {
    return { unit: skill, type: "skill", sourceDir: "inlined-skills", targetDir: "skills" };
  }
  const subagent = subagents.find((u) => u.name === name && u.origin === "inlined");
  if (subagent) {
    return {
      unit: subagent,
      type: "subagent",
      sourceDir: "inlined-subagents",
      targetDir: "subagents",
    };
  }
  return undefined;
};

export const promoteUnit = async (
  options: PromoteOptions,
  env: NodeJS.ProcessEnv = process.env,
  runner: GitRunner = systemGit,
  fetcher?: Fetcher,
): Promise<PromoteResult> => {
  const skillsetProblems = validateUnitName(options.skillset);
  if (skillsetProblems.length > 0) {
    return fail(
      "INVALID_NAME",
      `${JSON.stringify(options.skillset)} does not name a skillset: ${skillsetProblems.join("; ")}`,
      true,
    );
  }

  const unitProblems = validateUnitName(options.unit);
  if (unitProblems.length > 0) {
    return fail(
      "INVALID_NAME",
      `${JSON.stringify(options.unit)} does not name a unit: ${unitProblems.join("; ")}`,
      true,
    );
  }

  const readResult = await readSkillset(options.skillset, env);
  if (!readResult.ok) {
    return fail(readResult.code, readResult.message, false, readResult.suggestions);
  }

  const { skillset } = readResult;
  const found = findInlined(skillset.skills, skillset.subagents, options.unit);
  if (!found) {
    const inlinedNames = [
      ...skillset.skills.filter((u) => u.origin === "inlined").map((u) => u.name),
      ...skillset.subagents.filter((u) => u.origin === "inlined").map((u) => u.name),
    ];
    return fail(
      "UNIT_NOT_FOUND",
      `${JSON.stringify(options.unit)} is not an inlined skill or subagent in ${JSON.stringify(options.skillset)}` +
        (inlinedNames.length > 0 ? `; inlined units: ${inlinedNames.join(", ")}` : ""),
      false,
    );
  }

  const credentials = await resolveCredentials(env);
  let repoUrl = credentials.repo;

  if (!repoUrl && credentials.registrar && credentials.token) {
    const resolution = await resolveUnit(
      { name: options.skillset, version: undefined },
      env,
      fetcher,
    );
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

  const branch = `nori/promote-${options.skillset}-${options.unit}`;
  const tmpCheckout = await fs.mkdtemp(path.join(os.tmpdir(), "nori-promote-"));

  try {
    const cloneResult = await cloneSparse({
      repoUrl,
      dest: tmpCheckout,
      paths: [`skillsets/${options.skillset}`, `${found.targetDir}/${options.unit}`],
      token: credentials.token,
      env,
      runner,
    });

    if (!cloneResult.ok) {
      return fail("GIT_ERROR", cloneResult.message, false);
    }

    const topLevelDir = path.join(tmpCheckout, found.targetDir, options.unit);
    await fs.mkdir(topLevelDir, { recursive: true });

    for (const file of found.unit.files) {
      const dest = path.join(topLevelDir, file.relative);
      await fs.mkdir(path.dirname(dest), { recursive: true });
      await fs.writeFile(dest, file.contents, "utf8");
    }

    const unitManifest = { name: options.unit, version: "1.0.0", type: found.type };
    await fs.writeFile(
      path.join(topLevelDir, "nori.json"),
      `${JSON.stringify(unitManifest, null, 2)}\n`,
      "utf8",
    );

    const repoSkillsetDir = path.join(tmpCheckout, "skillsets", options.skillset);
    await fs.mkdir(repoSkillsetDir, { recursive: true });

    const existingManifest = { ...skillset.manifest };
    const depKey = found.type === "skill" ? "skills" : "subagents";
    const deps = existingManifest.dependencies ?? {};
    const typeDeps = { ...(deps[depKey] ?? {}), [options.unit]: "1.0.0" };
    existingManifest.dependencies = { ...deps, [depKey]: typeDeps };

    await fs.writeFile(
      path.join(repoSkillsetDir, "nori.json"),
      `${JSON.stringify(existingManifest, null, 2)}\n`,
      "utf8",
    );

    const inlinedDir = path.join(repoSkillsetDir, found.sourceDir, options.unit);
    await fs.rm(inlinedDir, { recursive: true, force: true });

    const branchResult = await checkoutBranch({ cwd: tmpCheckout, branch, runner });
    if (!branchResult.ok) {
      return fail("GIT_ERROR", branchResult.message, false);
    }

    const commitResult = await commitAll({
      cwd: tmpCheckout,
      message: `Promote ${options.unit} from ${options.skillset}`,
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
      name: options.unit,
      skillset: options.skillset,
      type: found.type,
      branch,
    };
  } finally {
    await fs.rm(tmpCheckout, { recursive: true, force: true });
  }
};
