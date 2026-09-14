import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { configPath } from "../core/paths.js";

/**
 * A throwaway `NORI_HOME` for one test.
 *
 * Tests pass `env` explicitly rather than mutating `process.env`, so files running in parallel
 * vitest workers cannot clobber each other's roots.
 */
export type TmpHome = {
  /** The `.nori` root. */
  home: string;
  /** An env object carrying only the override, to hand to the code under test. */
  env: NodeJS.ProcessEnv;
  cleanup: () => Promise<void>;
};

export const makeTmpHome = async (): Promise<TmpHome> => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "nori-test-"));
  return {
    home,
    env: { NORI_HOME: home },
    cleanup: async () => {
      await fs.rm(home, { recursive: true, force: true });
    },
  };
};

/**
 * A throwaway project directory for one test.
 *
 * Compiled output is folder-local and reads nothing from `NORI_HOME`, so a test of the writer needs
 * a project root rather than a nori-skillsets root.
 */
export type TmpProject = {
  /** The project root, standing in for a repository someone runs the CLI inside. */
  root: string;
  cleanup: () => Promise<void>;
};

export const makeTmpProject = async (): Promise<TmpProject> => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "nori-project-"));
  return {
    root,
    cleanup: async () => {
      await fs.rm(root, { recursive: true, force: true });
    },
  };
};

/**
 * Whether this process can be denied access by file permissions at all.
 *
 * root bypasses the permission bits, so tests that induce EACCES via `chmod` would silently
 * succeed instead of exercising the failure path.
 */
export const permissionsApply = (): boolean =>
  process.getuid === undefined || process.getuid() !== 0;

/**
 * Puts a settings file on disk directly, standing in for a hand edit or another version of the
 * tool, and returns its path. Bypasses the writer on purpose, so contents no writer would produce
 * can be tested.
 */
export const seedConfigFile = async (tmp: TmpHome, contents: string): Promise<string> => {
  const file = configPath(tmp.env);
  await fs.writeFile(file, contents, "utf8");
  return file;
};

/** Lists the immediate children of a directory, sorted. Returns [] when it does not exist. */
export const readdirSorted = async (dir: string): Promise<Array<string>> => {
  const entries = await fs.readdir(dir).catch((err: NodeJS.ErrnoException) => {
    if (err.code === "ENOENT") {
      return [] as Array<string>;
    }
    throw err;
  });
  return entries.sort();
};
