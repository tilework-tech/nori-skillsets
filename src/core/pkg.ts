/**
 * Where this package is installed, and what it says about itself.
 *
 * `src/<dir>/x.ts` compiles to `dist/<dir>/x.js`, so a module here sits the same distance below the
 * package root before and after a build. One relative expression therefore resolves identically
 * under the test runner and in an install, which is what lets the bundled asset be a real file
 * rather than a string baked into the source.
 *
 * `fileURLToPath(import.meta.url)` rather than `import.meta.dirname`, which needs Node 20.11 —
 * above this package's declared floor. Node resolves module specifiers through their real path, so
 * this still lands on the physical file under `npm link` or a symlinked global bin.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

/** Where this CLI's code is, so a reader can go look at what produced the output. */
export const installRoot = path.resolve(here, "..");

/** The directory holding `package.json`, which is one above the compiled tree. */
export const packageRoot = path.resolve(installRoot, "..");

type PackageManifest = { version: string; bin: Record<string, string> };

const manifest = (): PackageManifest =>
  JSON.parse(fs.readFileSync(path.join(packageRoot, "package.json"), "utf8")) as PackageManifest;

/**
 * The version this package declares.
 *
 * Read at runtime rather than baked in, because the release pipeline rewrites `package.json`
 * at publish time — a hardcoded literal would report the placeholder forever.
 */
export const packageVersion = (): string => manifest().version;

/**
 * Every command name this package installs.
 *
 * Read rather than typed out for the same reason as the version: v1's completion script had the
 * three names written into it, which is the drift class that also cost it ten commands.
 */
export const packageBinNames = (): Array<string> => Object.keys(manifest().bin);
