import { clearCredentials, resolveCredentials } from "../core/credentials.js";
import { credentialsPath } from "../core/paths.js";
import { revokeSession as defaultRevokeSession } from "../core/auth.js";
import { clearFirebase as defaultClearFirebase } from "../core/firebase.js";
import type { RevokeSessionResult } from "../core/auth.js";

export type LogoutDeps = {
  revokeSession?: (registrar: string, token: string) => Promise<RevokeSessionResult>;
  clearFirebase?: () => Promise<void>;
};

export type LogoutResult = { ok: true; path: string };

export const logout = async (
  env: NodeJS.ProcessEnv = process.env,
  deps: LogoutDeps = {},
): Promise<LogoutResult> => {
  const file = credentialsPath(env);
  const revoke = deps.revokeSession ?? defaultRevokeSession;
  const firebaseClear = deps.clearFirebase ?? defaultClearFirebase;

  const { registrar, token } = await resolveCredentials(env);

  if (registrar && token) {
    try {
      await revoke(registrar, token);
    } catch {
      // Best-effort: server may be unreachable or endpoint may not exist
    }
  }

  try {
    await firebaseClear();
  } catch {
    // Best-effort: Firebase may not have been initialized
  }

  await clearCredentials(env);
  return { ok: true, path: file };
};
