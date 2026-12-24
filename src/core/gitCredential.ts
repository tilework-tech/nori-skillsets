import { resolveCredentials } from "./credentials.js";

export type CredentialScope = { registrar: string; url: string };

/** Only the registrar's built-in Git endpoint accepts nori-skillsets API keys. */
export const registrarGitUrl = (registrar: string): string => {
  const base = new URL(registrar);
  if (
    !["https:", "http:"].includes(base.protocol) ||
    base.username ||
    base.password ||
    base.search ||
    base.hash
  ) {
    throw new Error("Registrar must be an HTTP URL without credentials, query, or fragment");
  }
  base.pathname = `${base.pathname.replace(/\/$/, "")}/git/repository.git`;
  return base.href;
};

export const getGitCredential = async (
  input: string,
  scope: CredentialScope,
  env: NodeJS.ProcessEnv = process.env,
): Promise<string> => {
  const endpoint = new URL(scope.url);
  if (endpoint.href !== registrarGitUrl(scope.registrar)) return "";
  const fields = new Map<string, string>();
  for (const line of input.split("\n")) {
    if (!line) break;
    const equal = line.indexOf("=");
    if (equal < 1 || line.includes("\0") || line.includes("\r")) return "";
    const key = line.slice(0, equal);
    // Git array attributes can repeat; this password helper does not use them.
    if (key.endsWith("[]")) continue;
    if (fields.has(key)) return "";
    fields.set(key, line.slice(equal + 1));
  }
  if (
    fields.get("protocol") !== endpoint.protocol.slice(0, -1) ||
    fields.get("host") !== endpoint.host ||
    fields.get("path") !== decodeURIComponent(endpoint.pathname.slice(1))
  )
    return "";
  const credentials = await resolveCredentials(env);
  if (!credentials.registrar || !credentials.token || /[\r\n\0]/.test(credentials.token)) return "";
  if (registrarGitUrl(credentials.registrar) !== endpoint.href) return "";
  return `username=nori\npassword=${credentials.token}\n\n`;
};
