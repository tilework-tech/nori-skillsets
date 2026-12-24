import fs from "node:fs/promises";

import { afterAll } from "vitest";

import { configPath, credentialsPath, noriHome, skillsetsDir } from "../core/paths.js";

/**
 * Fails the run if any test wrote into the real nori-skillsets home.
 *
 * Every test is supposed to pass an explicit `NORI_HOME` pointing at a temp directory. An
 * implementation that ignores that override would otherwise silently scribble on the developer's
 * own skillsets, and nothing else in the suite would notice.
 *
 * Only what nori-skillsets itself writes is watched: other tools keep their own files under the
 * same `~/.nori` and may write them while the suite runs.
 */
const realHome: NodeJS.ProcessEnv = {};
const realNoriHome = noriHome(realHome);

const snapshot = async (): Promise<string> => {
  const skillsets = await fs.readdir(skillsetsDir(realHome), { recursive: true }).catch(() => []);
  const files = await Promise.all(
    [configPath(realHome), credentialsPath(realHome)].map((file) =>
      fs.access(file).then(
        () => `${file} present`,
        () => `${file} absent`,
      ),
    ),
  );
  return [...skillsets.sort(), ...files].join("\n");
};

const before = await snapshot();

afterAll(async () => {
  const after = await snapshot();
  if (after !== before) {
    throw new Error(
      `CONTAINMENT BREAK: tests modified the real nori-skillsets home at ${realNoriHome}.\n` +
        `Every test must pass an explicit NORI_HOME pointing at a temp directory, and the code ` +
        `under test must honour it.`,
    );
  }
});
