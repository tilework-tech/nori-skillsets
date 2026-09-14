import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterAll } from "vitest";

/**
 * Fails the run if any test wrote into the real nori-skillsets home.
 *
 * Every test is supposed to pass an explicit `NORI_HOME` pointing at a temp directory. An
 * implementation that ignores that override would otherwise silently scribble on the developer's
 * own skillsets, and nothing else in the suite would notice.
 */
const realNoriHome = path.join(os.homedir(), ".nori");

const snapshot = async (): Promise<string> => {
  const entries = await fs.readdir(realNoriHome, { recursive: true }).catch(() => []);
  return entries.sort().join("\n");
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
