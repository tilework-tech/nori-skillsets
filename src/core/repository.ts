import path from "node:path";

import { loadConfig } from "./config.js";
import type { CompiledManifest } from "./compiled.js";

/** Project selections keep their source when the machine default changes. */
export const resolveRepository = async (
  previous: CompiledManifest | undefined,
  env: NodeJS.ProcessEnv,
): Promise<string> => {
  if (previous?.repository !== undefined) return previous.repository;
  const config = await loadConfig(env);
  if (!config.ok) throw new Error(config.message);
  const repository = config.config.repository?.[0];
  if (repository !== undefined) return path.resolve(repository);
  throw new Error(
    "Select a Git repository with `config set repository --value <checkout>`. " +
      "To migrate legacy cache content, copy authored files into skillsets/<name> in that checkout, " +
      "reconstruct dependency declarations and locks, then preview with `layer --local`. " +
      "Existing cache files have not been changed.",
  );
};
