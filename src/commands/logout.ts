import { clearCredentials } from "../core/credentials.js";
import { credentialsPath } from "../core/paths.js";
import { clearFirebase as defaultClearFirebase } from "../core/firebase.js";

export type LogoutDeps = {
  clearFirebase?: () => Promise<void>;
};

export type LogoutResult = { ok: true; path: string };

export const logout = async (
  env: NodeJS.ProcessEnv = process.env,
  deps: LogoutDeps = {},
): Promise<LogoutResult> => {
  const file = credentialsPath(env);
  const firebaseClear = deps.clearFirebase ?? defaultClearFirebase;

  try {
    await firebaseClear();
  } catch {
    // Best-effort: Firebase may not have been initialized
  }

  await clearCredentials(env);
  return { ok: true, path: file };
};
