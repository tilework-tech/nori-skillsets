import path from "node:path";
import { fileURLToPath } from "node:url";

import { resolveCredentials } from "./credentials.js";
import { registrarGitUrl } from "./gitCredential.js";

/**
 * Whether a repository value names a Git URL rather than a checkout on this machine. A value that
 * starts with `-` is never a URL: Git would read it as an option.
 */
export const isGitUrl = (value: string): boolean =>
  !value.startsWith("-") &&
  (/^[a-z][a-z0-9+.-]*:\/\//i.test(value) ||
    (!path.isAbsolute(value) && /^[^/\\:]+(?:@[^/\\:]+)?:/.test(value)));

/** A repository value as stored: a Git URL as given, a checkout path made absolute. */
export const repositoryLocation = (value: string, cwd: string = process.cwd()): string =>
  isGitUrl(value) ? value : path.resolve(cwd, value);

const shellQuote = (value: string): string => `'${value.replace(/'/g, `'"'"'`)}'`;

const helperPath = (): string => {
  const current = fileURLToPath(new URL("../cli/git-credential.js", import.meta.url));
  return current.replace(
    `${path.sep}src${path.sep}cli${path.sep}`,
    `${path.sep}dist${path.sep}cli${path.sep}`,
  );
};

/**
 * The Git configuration that lends the logged-in registrar's credential to `url`, and to nothing
 * else. Passed on each command line, so the credential is never written to any configuration.
 */
export const credentialConfig = (url: string, registrar: string): string[] => {
  const helper = `!${[process.execPath, helperPath(), "--registrar", registrar, "--url", url]
    .map(shellQuote)
    .join(" ")}`;
  return [
    `credential.${url}.helper=`,
    `credential.${url}.helper=${helper}`,
    `credential.${url}.useHttpPath=true`,
    `http.${url}.followRedirects=false`,
  ];
};

/** The credential configuration for `url` when it is the logged-in registrar's Git endpoint. */
export const registrarCredentialConfig = async (
  url: string,
  env: NodeJS.ProcessEnv,
): Promise<string[]> => {
  const credentials = await resolveCredentials(env);
  if (!credentials.registrar || !credentials.token) return [];
  return registrarGitUrl(credentials.registrar) === url
    ? credentialConfig(url, credentials.registrar)
    : [];
};
