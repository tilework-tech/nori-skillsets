import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

/** Where this CLI is installed, so a reader can go look at the code that produced the output. */
export const installRoot = path.resolve(here, "..");

/** Absolute path of a module under the package root, e.g. `sourceFile("commands/new")`. */
export const sourceFile = (relative: string): string => {
  const extension = path.extname(fileURLToPath(import.meta.url));
  return path.join(installRoot, `${relative}${extension}`);
};

/**
 * The version this package declares.
 *
 * Read at runtime rather than baked in, because the release pipeline rewrites `package.json`
 * at publish time — a hardcoded literal would report the placeholder forever.
 */
export const packageVersion = (): string => {
  const manifest = path.resolve(installRoot, "..", "package.json");
  return JSON.parse(fs.readFileSync(manifest, "utf8")).version;
};
