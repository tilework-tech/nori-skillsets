import { execFile, execFileSync } from "node:child_process";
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

export const makeGitRepository = async (
  objectFormat: "sha1" | "sha256" = "sha1",
): Promise<GitRepository> => {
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
  await git("init", "--initial-branch=main", `--object-format=${objectFormat}`);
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

/**
 * Writes one repository unit: `skillsets/<name>`, or a shared `skills/<name>` or `agents/<name>`.
 */
export const writeGitUnit = async (
  repo: GitRepository,
  unit: string,
  version = "1.0.0",
  options: {
    contents?: string;
    dependencies?: { skills?: Record<string, string>; agents?: Record<string, string> };
  } = {},
): Promise<void> => {
  const [kind, name] = unit.split("/");
  const type = kind === "skillsets" ? "skillset" : kind === "skills" ? "skill" : "subagent";
  const entry = type === "skillset" ? "AGENTS.md" : type === "skill" ? "SKILL.md" : "SUBAGENT.md";
  await repo.write(
    `${unit}/nori.json`,
    JSON.stringify({ name, version, type, dependencies: options.dependencies }),
  );
  await repo.write(`${unit}/${entry}`, options.contents ?? `${unit} ${version}\n`);
};

/**
 * Builds a release the way the registrar does: an annotated `<unit>@<version>` tag on a commit
 * whose only parent is `main` and whose tree holds only the unit's folder. A skillset release
 * also carries a copy of each shared unit in `copies`, taken from `main`, under its own `skills/`
 * or `agents/` folder.
 */
export const tagRelease = async (
  repo: Pick<GitRepository, "root" | "env">,
  unit: string,
  version: string,
  copies: ReadonlyArray<string> = [],
): Promise<string> => {
  const run = (args: string[], input?: string): string =>
    execFileSync("git", args, { cwd: repo.root, env: repo.env, input, encoding: "utf8" }).trim();
  const folderEntry = (name: string, sha: string): string => `040000 tree ${sha}\t${name}`;
  const mktree = (lines: string[]): string =>
    run(["mktree"], lines.map((line) => `${line}\n`).join(""));
  const listing = (tree: string): string[] => run(["ls-tree", tree]).split("\n").filter(Boolean);

  let folder = run(["rev-parse", `HEAD:${unit}`]);
  if (copies.length > 0) {
    const entries = new Map(listing(folder).map((line) => [line.split("\t")[1], line]));
    for (const dir of ["skills", "agents"]) {
      const own = entries.has(dir) ? listing(`${folder}:${dir}`) : [];
      const copied = copies
        .filter((copy) => copy.startsWith(`${dir}/`))
        .map((copy) => folderEntry(copy.slice(dir.length + 1), run(["rev-parse", `HEAD:${copy}`])));
      if (own.length + copied.length > 0)
        entries.set(dir, folderEntry(dir, mktree([...own, ...copied])));
    }
    folder = mktree([...entries.values()]);
  }
  const [kind = "", name = ""] = unit.split("/");
  const root = mktree([folderEntry(kind, mktree([folderEntry(name, folder)]))]);
  const release = run(["commit-tree", root, "-p", "HEAD", "-m", `Release ${unit} ${version}`]);
  run(["tag", "-a", "-m", `${unit}@${version}`, `${unit}@${version}`, release]);
  return release;
};

/** Writes a unit on `main`, commits it, and releases it. Answers the release commit. */
export const releaseGitUnit = async (
  repo: GitRepository,
  unit: string,
  version = "1.0.0",
  options: Parameters<typeof writeGitUnit>[3] & { copies?: ReadonlyArray<string> } = {},
): Promise<string> => {
  await writeGitUnit(repo, unit, version, options);
  await repo.commit();
  return tagRelease(repo, unit, version, options.copies);
};
