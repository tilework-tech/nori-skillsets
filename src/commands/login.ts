import { loadCredentials, saveCredentials } from "../core/credentials.js";
import { credentialsPath } from "../core/paths.js";

export type LoginOptions = {
  registrar: string;
  token: string;
  repo?: string;
};

export type LoginResult =
  { ok: true; registrar: string; path: string } | { ok: false; code: string; message: string };

export const login = async (
  options: LoginOptions,
  env: NodeJS.ProcessEnv = process.env,
): Promise<LoginResult> => {
  const file = credentialsPath(env);

  const existing = await loadCredentials(env);
  if (!existing.ok) {
    return { ok: false, code: existing.code, message: existing.message };
  }

  const merged = { ...existing.credentials, registrar: options.registrar, token: options.token };
  if (options.repo !== undefined) {
    merged.repo = options.repo;
  }
  await saveCredentials(merged, env);

  return { ok: true, registrar: options.registrar, path: file };
};
