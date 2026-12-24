import fs from "node:fs/promises";
import path from "node:path";

import { z } from "zod";

import { AGENT_NAMES, DEFAULT_AGENT } from "./agents.js";
import { readJsonFile, writeJsonAtomic } from "./fsutil.js";
import { configPath } from "./paths.js";

export const CONFIG_KEYS = ["agents", "repository"] as const;

export type ConfigKey = (typeof CONFIG_KEYS)[number];

export type KeyDescriptor = {
  description: string;
  /** What the key means when nobody has set it. Every key is list-valued today. */
  fallback: ReadonlyArray<string>;
  /** The complete set of values this version accepts, which is also what an error enumerates. */
  allowed: ReadonlyArray<string>;
};

export const CONFIG_KEY_INFO: Record<ConfigKey, KeyDescriptor> = {
  repository: { description: "local Git checkout used by new projects", fallback: [], allowed: [] },
  agents: {
    description: "agents to compile for, in the order given",
    fallback: [DEFAULT_AGENT],
    allowed: AGENT_NAMES,
  },
};

/**
 * Validates the file's shape and nothing else.
 *
 * `looseObject`, not `object` or `strictObject`, and the choice is load-bearing in both
 * directions. `object` silently strips keys it does not know, so an older client doing
 * read-modify-write would delete whatever a newer one wrote. `strictObject` would refuse to read
 * that file at all. Passing them through is the only option that leaves a mixed-version machine
 * working, and it is why callers must write back the object they were given rather than rebuild
 * one from named fields.
 *
 * Membership of a *value* in a known set is deliberately not checked here: a config naming an
 * agent this version has not heard of should still be readable, per spec principle 7.
 *
 * The protection covers unknown *keys* only. A known key whose shape a later version changes — say
 * `agents` becoming a list of objects — still fails to load here, and because a failed load also
 * blocks writing, the file becomes hand-edit-only for this version. That is the deliberate price of
 * validating shape at all.
 */
const configSchema = z.looseObject({
  agents: z.array(z.string()).optional(),
  repository: z.array(z.string().min(1)).max(1).optional(),
});

export type Config = z.infer<typeof configSchema>;

export type ConfigFailureCode = "CONFIG_UNREADABLE" | "CONFIG_UNPARSEABLE" | "CONFIG_INVALID";

export type ConfigLoad =
  | { ok: true; config: Config; problems: Array<string> }
  | { ok: false; code: ConfigFailureCode; message: string };

/** Values that are stored but that this version cannot act on. Reported, never fatal. */
const valueProblems = (config: Config): Array<string> =>
  CONFIG_KEYS.flatMap((key) => {
    if (key === "repository") return [];
    const info = CONFIG_KEY_INFO[key];
    return (config[key] ?? [])
      .filter((value) => !info.allowed.includes(value))
      .map(
        (value) =>
          `${key}: this version does not recognise ${JSON.stringify(value)} ` +
          `(it knows ${info.allowed.join(", ")})`,
      );
  });

export const loadConfig = async (env: NodeJS.ProcessEnv = process.env): Promise<ConfigLoad> => {
  const file = configPath(env);
  const read = await readJsonFile(file);

  if (read.status === "absent") {
    return { ok: true, config: {}, problems: [] };
  }
  if (read.status === "unreadable") {
    return { ok: false, code: "CONFIG_UNREADABLE", message: read.message };
  }
  if (read.status === "unparseable") {
    return { ok: false, code: "CONFIG_UNPARSEABLE", message: read.message };
  }

  const parsed = configSchema.safeParse(read.value);
  if (!parsed.success) {
    return {
      ok: false,
      code: "CONFIG_INVALID",
      message: `${file} is not a valid configuration:\n${z.prettifyError(parsed.error)}`,
    };
  }

  return { ok: true, config: parsed.data, problems: valueProblems(parsed.data) };
};

/**
 * Replaces the settings file with `config`.
 *
 * The re-read narrows — it cannot close — the window between a caller reading and this writing, so
 * a file that became unreadable in between is not overwritten. Nothing here makes concurrent
 * writers safe: there is no lock, so two racing writes can still lose one another's updates. What
 * is guaranteed is that neither leaves an unreadable file behind. Callers report a bad file
 * themselves before getting here, which leaves this as the guard of last resort, hence a throw
 * rather than a returned result.
 */
export const saveConfig = async (
  config: Config,
  env: NodeJS.ProcessEnv = process.env,
): Promise<void> => {
  const file = configPath(env);
  await fs.mkdir(path.dirname(file), { recursive: true });

  const existing = await loadConfig(env);
  if (!existing.ok) {
    throw new Error(
      `refusing to write ${file} because its current contents could not be read: ` +
        `${existing.message}`,
    );
  }

  await writeJsonAtomic(file, config);
};
