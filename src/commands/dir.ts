import { skillsetsDir } from "../core/paths.js";

/** The local cache directory that `new` writes into and `list` reads from. */
export const cacheDir = (env: NodeJS.ProcessEnv = process.env): string => skillsetsDir(env);
