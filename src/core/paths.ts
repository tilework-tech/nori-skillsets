import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

/**
 * Root for all nori-skillsets state.
 *
 * `env` is a parameter rather than a global read so tests can point it at a temp directory without
 * mutating `process.env`, which parallel test workers share.
 */
export const noriHome = (env: NodeJS.ProcessEnv = process.env): string => {
  const override = env.NORI_HOME?.trim();
  if (override !== undefined && override.length > 0) {
    return path.resolve(override);
  }
  return path.join(os.homedir(), ".nori");
};

export const skillsetsDir = (env: NodeJS.ProcessEnv = process.env): string =>
  path.join(noriHome(env), "skillsets");

/**
 * The machine-wide settings file.
 *
 * It sits beside the cache rather than inside it, so `NORI_HOME` isolates both at once — the v1
 * client kept its config at `~/.nori-config.json`, outside the root its own override named.
 */
export const configPath = (env: NodeJS.ProcessEnv = process.env): string =>
  path.join(noriHome(env), "config.json");

export const credentialsPath = (env: NodeJS.ProcessEnv = process.env): string =>
  path.join(noriHome(env), "credentials.json");

/**
 * Where nori-skillsets keeps its own state inside a project it has compiled into.
 *
 * Deliberately takes the project root rather than an env, and is therefore not redirectable by
 * `NORI_HOME`: this state has to travel with the folder. A global table keyed on the absolute path
 * answers for the wrong directory the moment anyone runs `cp -r`, adds a worktree, or moves a
 * checkout, which is the failure spec §3.4 chose folder-local storage to avoid.
 *
 * The directory ignores itself — see {@link saveCompiledManifest} — rather than appending to the
 * user's own `.gitignore`, following pytest, mypy, husky and Next.js.
 */
export const compiledStateDir = (root: string): string => path.join(root, ".nori");

export const compiledManifestPath = (root: string): string =>
  path.join(compiledStateDir(root), "manifest.json");

/**
 * Whether `target` names something strictly beneath `root`.
 *
 * `rel.startsWith("..")` is the obvious predicate and it is wrong: `path.relative` produces
 * `"..foo"` for a legitimate file named `..foo`, so a real path gets rejected. Testing for the
 * separator is what distinguishes the two. `isAbsolute` is not redundant either — a Windows drive
 * change makes `path.relative` return the target unchanged, and nothing else here catches that.
 */
export const isInsideProject = (root: string, target: string): boolean => {
  const rel = path.relative(root, target);
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
};

/**
 * Resolves a single unit's directory, refusing anything that would land outside the cache.
 *
 * This check is deliberately independent of {@link validateUnitName}: this is the join site where
 * a traversal would become a real write, so it does not assume the name was validated first.
 */
export const skillsetDir = (name: string, env: NodeJS.ProcessEnv = process.env): string => {
  const root = skillsetsDir(env);
  const resolved = path.resolve(root, name);
  const isSingleSegment = name.length > 0 && name === path.basename(name);
  const isDirectChild = path.dirname(resolved) === root && resolved !== root;
  if (!isSingleSegment || !isDirectChild) {
    throw new Error(
      `refusing to resolve unit name ${JSON.stringify(name)}: a unit name must be a plain ` +
        `directory name directly inside ${root}`,
    );
  }
  return resolved;
};

/** Check existing ancestors and the leaf against the selected project's physical root. */
export const staysInsideProject = async (root: string, target: string): Promise<boolean> => {
  const absoluteRoot = path.resolve(root);
  const absoluteTarget = path.resolve(target);
  if (!isInsideProject(absoluteRoot, absoluteTarget)) return false;
  const physicalRoot = await fs.realpath(absoluteRoot).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return absoluteRoot;
    throw error;
  });
  let current = absoluteRoot;
  for (const segment of path.relative(absoluteRoot, absoluteTarget).split(path.sep)) {
    current = path.join(current, segment);
    const entry = await fs.lstat(current).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT" || error.code === "ENOTDIR") return undefined;
      throw error;
    });
    if (entry === undefined) return true;
    if (entry.isSymbolicLink()) {
      const resolved = await fs.realpath(current).catch(() => undefined);
      if (resolved === undefined || !isInsideProject(physicalRoot, resolved)) return false;
    }
  }
  return true;
};
