import os from "node:os";
import path from "node:path";

/**
 * Root for all nori state.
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
