export type InteractivityOptions = {
  stdin?: { isTTY?: boolean };
  stdout?: { isTTY?: boolean };
  env?: NodeJS.ProcessEnv;
  nonInteractiveFlag?: boolean;
};

const FALSY_VALUES: ReadonlySet<string> = new Set(["", "0", "false"]);

export const isTruthyEnvValue = (value: string | undefined | null): boolean => {
  if (value === undefined || value === null) return false;
  return !FALSY_VALUES.has(value.toLowerCase());
};

export const isInteractive = (options?: InteractivityOptions): boolean => {
  const stdin = options?.stdin ?? process.stdin;
  const stdout = options?.stdout ?? process.stdout;
  const env = options?.env ?? process.env;

  if (options?.nonInteractiveFlag) return false;
  if (isTruthyEnvValue(env.CI)) return false;
  if (stdin.isTTY !== true) return false;
  if (stdout.isTTY !== true) return false;

  return true;
};
