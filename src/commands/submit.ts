import fs from "node:fs/promises";
import path from "node:path";

import { validateUnitName } from "../core/names.js";
import { readSkillset, type ReadSkillsetFailureCode } from "../core/skillset.js";
import { submitToRegistrar, type Fetcher } from "../core/registrar.js";

export type SubmitFailureCode = ReadSkillsetFailureCode | "NOT_LOGGED_IN" | "SUBMIT_ERROR";

export type SubmitSuccess = {
  ok: true;
  name: string;
  branch: string;
  pullRequest: { number: number; url: string };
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

const collectFiles = async (dir: string, base: string = ""): Promise<Record<string, string>> => {
  const files: Record<string, string> = {};
  const entries = await fs.readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (base === "" && DROPPED_DIRS.has(entry.name)) continue;
    const relative = base ? `${base}/${entry.name}` : entry.name;
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const nested = await collectFiles(fullPath, relative);
      Object.assign(files, nested);
    } else {
      files[relative] = await fs.readFile(fullPath, "utf8");
    }
  }
  return files;
};

export const submitUnit = async (
  options: SubmitOptions,
  env: NodeJS.ProcessEnv = process.env,
  fetcher: Fetcher = fetch,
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

  const files = await collectFiles(readResult.skillset.dir);

  const result = await submitToRegistrar(
    { unit: `skillsets/${options.name}`, files },
    env,
    fetcher,
  );

  if (!result.ok) {
    return fail(
      result.code === "NOT_LOGGED_IN" ? "NOT_LOGGED_IN" : "SUBMIT_ERROR",
      result.message,
      false,
    );
  }

  return {
    ok: true,
    name: options.name,
    branch: result.branch,
    pullRequest: result.pullRequest,
  };
};
