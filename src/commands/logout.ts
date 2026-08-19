import { clearCredentials } from "../core/credentials.js";
import { credentialsPath } from "../core/paths.js";

export type LogoutResult = { ok: true; path: string };

export const logout = async (env: NodeJS.ProcessEnv = process.env): Promise<LogoutResult> => {
  const file = credentialsPath(env);
  await clearCredentials(env);
  return { ok: true, path: file };
};
