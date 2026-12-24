import {
  CONFIG_KEYS,
  CONFIG_KEY_INFO,
  loadConfig,
  saveConfig,
  type Config,
  type ConfigFailureCode,
  type ConfigKey,
  type ConfigLoad,
} from "../core/config.js";
import { repositoryLocation } from "../core/gitRemote.js";
import { configPath } from "../core/paths.js";
import { nearestMatches } from "../core/suggest.js";

export type ConfigInteractiveDeps = {
  selectAgents?: (
    currentAgents: string[],
    allAgents: ReadonlyArray<string>,
  ) => Promise<string[] | null>;
};

export type ConfigInteractiveResult =
  | { ok: true; entries: ConfigEntry[]; changed: boolean; path: string }
  | { ok: false; code: "CANCELLED" | ConfigFailure["code"]; message: string };

export type ConfigEntry = {
  key: ConfigKey;
  value: Array<string>;
  /** False when the value shown is this version's default rather than a stored choice. */
  isSet: boolean;
};

export type ConfigFailure = {
  ok: false;
  code: "UNKNOWN_KEY" | "INVALID_VALUE" | "MISSING_VALUE" | ConfigFailureCode;
  message: string;
  suggestions: Array<string>;
  /**
   * True when the input came from a set the CLI could have listed, which makes it a usage error
   * rather than a command that ran and failed.
   */
  usage: boolean;
};

export type ConfigReadResult =
  { ok: true; entry: ConfigEntry; problems: Array<string> } | ConfigFailure;

export type ConfigListResult =
  { ok: true; entries: Array<ConfigEntry>; problems: Array<string> } | ConfigFailure;

export type ConfigWriteResult =
  { ok: true; entry: ConfigEntry; changed: boolean; path: string } | ConfigFailure;

const isConfigKey = (key: string): key is ConfigKey =>
  (CONFIG_KEYS as ReadonlyArray<string>).includes(key);

const unknownKey = (key: string): ConfigFailure => ({
  ok: false,
  code: "UNKNOWN_KEY",
  message: `unknown config key ${JSON.stringify(key)}; the keys are: ${CONFIG_KEYS.join(", ")}`,
  suggestions: nearestMatches(key, CONFIG_KEYS),
  usage: true,
});

const unusableConfig = (load: Extract<ConfigLoad, { ok: false }>): ConfigFailure => ({
  ok: false,
  code: load.code,
  message: load.message,
  suggestions: [],
  usage: false,
});

const rejectedValues = (key: ConfigKey, values: Array<string>): ConfigFailure => {
  const allowed = CONFIG_KEY_INFO[key].allowed;
  return {
    ok: false,
    code: "INVALID_VALUE",
    message:
      `${values.map((value) => JSON.stringify(value)).join(", ")} cannot be used for ${key}; ` +
      `the accepted values are: ${allowed.join(", ")}`,
    suggestions: [...new Set(values.flatMap((value) => nearestMatches(value, allowed)))],
    usage: true,
  };
};

const entryFor = (key: ConfigKey, config: Config): ConfigEntry => {
  const stored = config[key];
  return {
    key,
    value: stored === undefined ? [...CONFIG_KEY_INFO[key].fallback] : [...stored],
    isSet: stored !== undefined,
  };
};

const sameValues = (
  left: ReadonlyArray<string> | undefined,
  right: ReadonlyArray<string>,
): boolean =>
  left !== undefined &&
  left.length === right.length &&
  left.every((item, at) => item === right[at]);

/**
 * What a new value is judged against to decide whether anything changed.
 *
 * `set` and `unset` are about whether a choice is recorded at all, so they compare against what is
 * stored: setting a key to exactly its default is still the user choosing it. `add` and `remove`
 * are about content, so they compare against the value in force — which for an unset key is the
 * default. Comparing those against the stored value instead would make a no-op `remove` write the
 * default out and mark the key chosen, silently pinning a target nobody picked.
 */
type Baseline = "stored" | "in force";

/**
 * Applies a new value for one key, writing only when something actually differs.
 *
 * `next` is a function of the current config rather than a ready-made value so that an
 * incremental edit reads the file exactly once, immediately before writing it back. Skipping the
 * write when nothing changed is what lets `add` and `remove` be re-run safely: an agent
 * converging on a desired state should not have to look first, because looking and then acting
 * is a race.
 */
const commit = async (
  key: ConfigKey,
  next: (config: Config) => Array<string> | undefined,
  baseline: Baseline,
  env: NodeJS.ProcessEnv,
): Promise<ConfigWriteResult> => {
  const load = await loadConfig(env);
  if (!load.ok) {
    return unusableConfig(load);
  }

  const stored = load.config[key];
  const wanted = next(load.config);
  const before = baseline === "stored" ? stored : entryFor(key, load.config).value;
  const changed = wanted === undefined ? stored !== undefined : !sameValues(before, wanted);

  if (!changed) {
    return { ok: true, entry: entryFor(key, load.config), changed, path: configPath(env) };
  }

  // Spread the loaded object so keys written by another version travel through untouched.
  const updated: Config = { ...load.config };
  if (wanted === undefined) {
    delete updated[key];
  } else {
    updated[key] = wanted;
  }
  await saveConfig(updated, env);
  return { ok: true, entry: entryFor(key, updated), changed, path: configPath(env) };
};

const withoutRepeats = (values: Array<string>): Array<string> => [...new Set(values)];

export const configGet = async (
  key: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<ConfigReadResult> => {
  if (!isConfigKey(key)) {
    return unknownKey(key);
  }

  const load = await loadConfig(env);
  if (!load.ok) {
    return unusableConfig(load);
  }

  return { ok: true, entry: entryFor(key, load.config), problems: load.problems };
};

export const configList = async (
  env: NodeJS.ProcessEnv = process.env,
): Promise<ConfigListResult> => {
  const load = await loadConfig(env);
  if (!load.ok) {
    return unusableConfig(load);
  }

  return {
    ok: true,
    entries: CONFIG_KEYS.map((key) => entryFor(key, load.config)),
    problems: load.problems,
  };
};

export const configSet = async (
  args: { key: string; values: Array<string> },
  env: NodeJS.ProcessEnv = process.env,
): Promise<ConfigWriteResult> => {
  if (!isConfigKey(args.key)) {
    return unknownKey(args.key);
  }
  if (args.values.length === 0) {
    return {
      ok: false,
      code: "MISSING_VALUE",
      message:
        `set needs at least one --value for ${args.key}; ` +
        `to clear it and go back to the default, run \`nori-skillsets config unset ${args.key}\``,
      suggestions: [],
      usage: true,
    };
  }

  if (args.key === "repository") {
    if (args.values.length !== 1) return rejectedValues("repository", args.values);
    return commit(
      "repository",
      () => [repositoryLocation(args.values[0] as string)],
      "stored",
      env,
    );
  }
  const allowed = CONFIG_KEY_INFO[args.key].allowed;
  const rejected = args.values.filter((value) => !allowed.includes(value));
  if (rejected.length > 0) {
    return rejectedValues(args.key, rejected);
  }

  const key = args.key;
  return commit(key, () => withoutRepeats(args.values), "stored", env);
};

export const configAdd = async (
  args: { key: string; value: string },
  env: NodeJS.ProcessEnv = process.env,
): Promise<ConfigWriteResult> => {
  if (!isConfigKey(args.key)) {
    return unknownKey(args.key);
  }
  if (args.key === "repository") return configSet({ key: args.key, values: [args.value] }, env);
  if (!CONFIG_KEY_INFO[args.key].allowed.includes(args.value)) {
    return rejectedValues(args.key, [args.value]);
  }

  const key = args.key;
  return commit(
    key,
    (config) => withoutRepeats([...entryFor(key, config).value, args.value]),
    "in force",
    env,
  );
};

export const configRemove = async (
  args: { key: string; value: string },
  env: NodeJS.ProcessEnv = process.env,
): Promise<ConfigWriteResult> => {
  if (!isConfigKey(args.key)) {
    return unknownKey(args.key);
  }

  const key = args.key;
  // No membership check on the value: removing something that is not there is already the
  // requested end state, and rejecting it would only force the caller to look first.
  return commit(
    key,
    (config) => entryFor(key, config).value.filter((value) => value !== args.value),
    "in force",
    env,
  );
};

export const configUnset = async (
  key: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<ConfigWriteResult> => {
  if (!isConfigKey(key)) {
    return unknownKey(key);
  }

  return commit(key, () => undefined, "stored", env);
};

const defaultSelectAgents = async (
  currentAgents: string[],
  allAgents: ReadonlyArray<string>,
): Promise<string[] | null> => {
  const prompts = await import("@clack/prompts");
  prompts.intro("Configure nori-skillsets");

  const selected = await prompts.multiselect({
    message: "Which agents do you want to use?",
    options: allAgents.map((name) => ({ value: name, label: name })),
    initialValues: [...currentAgents],
    required: true,
  });

  if (prompts.isCancel(selected)) {
    prompts.cancel("configuration cancelled");
    return null;
  }

  prompts.outro(`Agents set to ${(selected as string[]).join(", ")}`);
  return selected as string[];
};

export const configInteractive = async (
  env: NodeJS.ProcessEnv = process.env,
  deps?: ConfigInteractiveDeps,
): Promise<ConfigInteractiveResult> => {
  const load = await loadConfig(env);
  if (!load.ok) {
    return { ok: false, code: load.code, message: load.message };
  }

  const current = load.config.agents ?? [...CONFIG_KEY_INFO.agents.fallback];
  const selectAgents = deps?.selectAgents ?? defaultSelectAgents;
  const selected = await selectAgents(current, CONFIG_KEY_INFO.agents.allowed);

  if (selected === null) {
    return { ok: false, code: "CANCELLED", message: "configuration cancelled" };
  }

  if (sameValues(current, selected)) {
    return {
      ok: true,
      entries: [entryFor("agents", load.config)],
      changed: false,
      path: configPath(env),
    };
  }

  const result = await configSet({ key: "agents", values: selected }, env);
  if (!result.ok) {
    return { ok: false, code: result.code, message: result.message };
  }

  return {
    ok: true,
    entries: [result.entry],
    changed: result.changed,
    path: result.path,
  };
};
