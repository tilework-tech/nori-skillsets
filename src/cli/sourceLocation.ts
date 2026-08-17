import path from "node:path";
import { fileURLToPath } from "node:url";

import { installRoot } from "../core/pkg.js";

/** Absolute path of a module under the package root, e.g. `sourceFile("commands/new")`. */
export const sourceFile = (relative: string): string => {
  const extension = path.extname(fileURLToPath(import.meta.url));
  return path.join(installRoot, `${relative}${extension}`);
};
