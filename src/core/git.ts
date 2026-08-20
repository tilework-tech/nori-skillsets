import { execFile as execFileCb } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFile = promisify(execFileCb);

export type GitRunnerOptions = {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
};

export type GitRunnerResult = {
  stdout: string;
  stderr: string;
};

export type GitRunner = (
  args: string[],
  options?: GitRunnerOptions,
) => Promise<GitRunnerResult>;

export const systemGit: GitRunner = async (args, options) => {
  const { stdout, stderr } = await execFile("git", args, {
    cwd: options?.cwd,
    env: options?.env,
    maxBuffer: 10 * 1024 * 1024,
  });
  return { stdout, stderr };
};

export type CloneSparseResult =
  | { ok: true; dest: string }
  | { ok: false; code: "GIT_ERROR"; message: string };

export type CloneSparseOptions = {
  repoUrl: string;
  dest: string;
  paths: string[];
  token?: string;
  env?: NodeJS.ProcessEnv;
  runner?: GitRunner;
};

const buildAuthEnv = async (
  token: string | undefined,
  baseEnv: NodeJS.ProcessEnv,
): Promise<{ env: NodeJS.ProcessEnv; cleanup: () => Promise<void> }> => {
  const env: NodeJS.ProcessEnv = {
    ...baseEnv,
    GIT_TERMINAL_PROMPT: "0",
  };

  let scriptDir: string | undefined;

  if (token) {
    scriptDir = await fs.mkdtemp(path.join(os.tmpdir(), "nori-askpass-"));
    const scriptPath = path.join(scriptDir, "askpass.sh");
    await fs.writeFile(scriptPath, '#!/bin/sh\necho "$NORI_GIT_TOKEN"\n', { mode: 0o700 });
    env.GIT_ASKPASS = scriptPath;
    env.NORI_GIT_TOKEN = token;
  }

  return {
    env,
    cleanup: async () => {
      if (scriptDir) {
        await fs.rm(scriptDir, { recursive: true, force: true });
      }
    },
  };
};

export const cloneSparse = async (options: CloneSparseOptions): Promise<CloneSparseResult> => {
  const runner = options.runner ?? systemGit;
  const auth = await buildAuthEnv(options.token, options.env ?? process.env);

  try {
    await runner(
      ["clone", "--filter=blob:none", "--sparse", "--no-tags", "--", options.repoUrl, options.dest],
      { env: auth.env },
    );

    if (options.paths.length > 0) {
      await runner(["sparse-checkout", "set", ...options.paths], {
        cwd: options.dest,
        env: auth.env,
      });
    }

    return { ok: true, dest: options.dest };
  } catch (err) {
    return {
      ok: false,
      code: "GIT_ERROR",
      message: (err as Error).message,
    };
  } finally {
    await auth.cleanup();
  }
};

export type SparseCheckoutAddResult =
  | { ok: true }
  | { ok: false; code: "GIT_ERROR"; message: string };

export type SparseCheckoutAddOptions = {
  repoDir: string;
  paths: string[];
  runner?: GitRunner;
};

export const sparseCheckoutAdd = async (
  options: SparseCheckoutAddOptions,
): Promise<SparseCheckoutAddResult> => {
  const runner = options.runner ?? systemGit;

  try {
    await runner(["sparse-checkout", "add", "--", ...options.paths], {
      cwd: options.repoDir,
    });
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      code: "GIT_ERROR",
      message: (err as Error).message,
    };
  }
};
