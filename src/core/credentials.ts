import fs from "node:fs/promises";
import path from "node:path";

import { z } from "zod";

import { readJsonFile, writeJsonAtomic } from "./fsutil.js";
import { credentialsPath } from "./paths.js";

const credentialsSchema = z.looseObject({
  registrar: z.string().optional(),
  token: z.string().optional(),
  repo: z.string().optional(),
});

export type Credentials = z.infer<typeof credentialsSchema>;

export type CredentialsFailureCode =
  "CREDENTIALS_UNREADABLE" | "CREDENTIALS_UNPARSEABLE" | "CREDENTIALS_INVALID";

export type CredentialsLoad =
  | { ok: true; credentials: Credentials }
  | { ok: false; code: CredentialsFailureCode; message: string };

export const loadCredentials = async (
  env: NodeJS.ProcessEnv = process.env,
): Promise<CredentialsLoad> => {
  const file = credentialsPath(env);
  const read = await readJsonFile(file);

  if (read.status === "absent") {
    return { ok: true, credentials: {} };
  }
  if (read.status === "unreadable") {
    return { ok: false, code: "CREDENTIALS_UNREADABLE", message: read.message };
  }
  if (read.status === "unparseable") {
    return { ok: false, code: "CREDENTIALS_UNPARSEABLE", message: read.message };
  }

  const parsed = credentialsSchema.safeParse(read.value);
  if (!parsed.success) {
    return {
      ok: false,
      code: "CREDENTIALS_INVALID",
      message: `${file} is not valid credentials:\n${z.prettifyError(parsed.error)}`,
    };
  }

  return { ok: true, credentials: parsed.data };
};

export const saveCredentials = async (
  credentials: Credentials,
  env: NodeJS.ProcessEnv = process.env,
): Promise<void> => {
  const file = credentialsPath(env);
  await fs.mkdir(path.dirname(file), { recursive: true });

  const existing = await loadCredentials(env);
  if (!existing.ok) {
    throw new Error(
      `refusing to write ${file} because its current contents could not be read: ` +
        `${existing.message}`,
    );
  }

  await writeJsonAtomic(file, credentials);
  if (process.platform !== "win32") {
    await fs.chmod(file, 0o600);
  }
};

export type ResolvedCredentials = {
  registrar: string | undefined;
  token: string | undefined;
  repo: string | undefined;
};

export const resolveCredentials = async (
  env: NodeJS.ProcessEnv = process.env,
): Promise<ResolvedCredentials> => {
  const envRegistrar = env.NORI_REGISTRAR?.trim();
  const envToken = env.NORI_TOKEN?.trim();
  const envRepo = env.NORI_REPO?.trim();

  const load = await loadCredentials(env);
  const stored = load.ok ? load.credentials : {};

  return {
    registrar:
      (envRegistrar && envRegistrar.length > 0 ? envRegistrar : stored.registrar) ?? undefined,
    token: (envToken && envToken.length > 0 ? envToken : stored.token) ?? undefined,
    repo: (envRepo && envRepo.length > 0 ? envRepo : stored.repo) ?? undefined,
  };
};

export const clearCredentials = async (env: NodeJS.ProcessEnv = process.env): Promise<void> => {
  const file = credentialsPath(env);
  try {
    await fs.unlink(file);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
      throw err;
    }
  }
};
