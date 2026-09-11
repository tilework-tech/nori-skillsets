import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);

export type GitRepository = {
  root: string;
  env: NodeJS.ProcessEnv;
  git: (...args: string[]) => Promise<string>;
  write: (relative: string, contents: string) => Promise<void>;
  commit: () => Promise<string>;
  cleanup: () => Promise<void>;
};

export const makeGitRepository = async (): Promise<GitRepository> => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "nori-git-test-"));
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    HOME: root,
    NORI_HOME: path.join(root, ".test-nori"),
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: os.devNull,
    GIT_TERMINAL_PROMPT: "0",
    GIT_AUTHOR_NAME: "Nori Test",
    GIT_AUTHOR_EMAIL: "test@example.invalid",
    GIT_COMMITTER_NAME: "Nori Test",
    GIT_COMMITTER_EMAIL: "test@example.invalid",
  };
  const git = async (...args: string[]): Promise<string> =>
    (await exec("git", args, { cwd: root, env })).stdout.trim();
  await git("init", "--initial-branch=main");
  const write = async (relative: string, contents: string): Promise<void> => {
    const target = path.join(root, relative);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, contents);
  };
  return {
    root,
    env,
    git,
    write,
    commit: async () => {
      await git("add", "--all");
      await git("commit", "--allow-empty", "-m", "fixture");
      return git("rev-parse", "HEAD");
    },
    cleanup: () => fs.rm(root, { recursive: true, force: true }),
  };
};

export type LockedUnits = Record<string, { version: string; sha: string }>;

export const writeGitUnit = async (
  repo: GitRepository,
  unit: string,
  version = "1.0.0",
  options: {
    contents?: string;
    dependencies?: { skills?: Record<string, string>; subagents?: Record<string, string> };
    resolved?: LockedUnits;
  } = {},
): Promise<void> => {
  const [kind, name] = unit.split("/");
  const type = kind === "skillsets" ? "skillset" : kind === "skills" ? "skill" : "subagent";
  const entry = type === "skillset" ? "AGENTS.md" : type === "skill" ? "SKILL.md" : "SUBAGENT.md";
  await repo.write(
    `${unit}/nori.json`,
    JSON.stringify({ name, version, type, dependencies: options.dependencies }),
  );
  await repo.write(
    `${unit}/nori.lock`,
    JSON.stringify({ lockfileVersion: 1, unit, version, resolved: options.resolved ?? {} }),
  );
  await repo.write(`${unit}/${entry}`, options.contents ?? `${unit} ${version}\n`);
};

export const releaseGitUnit = async (
  repo: GitRepository,
  unit: string,
  version = "1.0.0",
  options: Parameters<typeof writeGitUnit>[3] = {},
): Promise<string> => {
  await writeGitUnit(repo, unit, version, options);
  const sha = await repo.commit();
  await repo.git("tag", `${unit}@${version}`, sha);
  return sha;
};
