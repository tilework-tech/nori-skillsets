import fs from "node:fs/promises";
import path from "node:path";

import { readJsonFile } from "../core/fsutil.js";
import { parseManifest, type UnitType } from "../core/manifest.js";
import { skillsetsDir } from "../core/paths.js";

export const MANIFEST_FILE = "nori.json";

export type ListedUnit = {
  name: string;
  version: string;
  type: UnitType;
};

export type UnitProblem = {
  name: string;
  message: string;
};

export type ListResult = {
  units: Array<ListedUnit>;
  problems: Array<UnitProblem>;
};

/**
 * Enumerates the units in the local cache.
 *
 * A unit is a directory directly inside the cache containing a `nori.json`; the scan does not
 * recurse, so nested layouts are not units. A broken manifest is reported rather than thrown,
 * because one bad entry must not hide every healthy one.
 */
export const listUnits = async (env: NodeJS.ProcessEnv = process.env): Promise<ListResult> => {
  const root = skillsetsDir(env);
  const entries = await fs
    .readdir(root, { withFileTypes: true })
    .catch((err: NodeJS.ErrnoException) => {
      if (err.code === "ENOENT") {
        return [];
      }
      throw err;
    });

  const units: Array<ListedUnit> = [];
  const problems: Array<UnitProblem> = [];

  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    // Symlinks are followed: a unit linked in from elsewhere is still a unit, and refusing to
    // list one that `new` would refuse to overwrite would be contradictory.
    const isCandidate = entry.isDirectory() || entry.isSymbolicLink();
    if (!isCandidate || entry.name.startsWith(".")) {
      continue;
    }

    const manifestPath = path.join(root, entry.name, MANIFEST_FILE);
    const read = await readJsonFile(manifestPath);
    if (read.status === "absent") {
      continue;
    }
    if (read.status === "unreadable" || read.status === "unparseable") {
      problems.push({ name: entry.name, message: read.message });
      continue;
    }

    const parsed = parseManifest(read.value);
    if (!parsed.ok) {
      problems.push({
        name: entry.name,
        message: `${manifestPath} is not a valid manifest:\n${parsed.message}`,
      });
      continue;
    }

    // The directory name is the unit's address in the cache, so it wins over the manifest's own
    // name — a renamed fork whose manifest has not caught up is a normal intermediate state.
    units.push({ name: entry.name, version: parsed.value.version, type: parsed.value.type });
  }

  return { units, problems };
};
