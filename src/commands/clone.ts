import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { resolveCredentials } from "../core/credentials.js";
import { registrarGitUrl } from "../core/gitCredential.js";

const exec = promisify(execFile);
export type CloneOptions = { source?: string; destination?: string; registrar?: string };
export type CloneResult =
  | { ok: true; path: string; source: string }
  | { ok: false; code: string; message: string; usage: false };

const shellQuote = (value: string): string => `'${value.replace(/'/g, `'"'"'`)}'`;
const failure = (code: string, message: string): CloneResult => ({
  ok: false,
  code,
  message,
  usage: false,
});

const helperPath = (): string => {
  const current = fileURLToPath(new URL("../cli/git-credential.js", import.meta.url));
  return current.replace(
    `${path.sep}src${path.sep}cli${path.sep}`,
    `${path.sep}dist${path.sep}cli${path.sep}`,
  );
};

export const cloneRepository = async (
  options: CloneOptions,
  env: NodeJS.ProcessEnv = process.env,
  cwd: string = process.cwd(),
): Promise<CloneResult> => {
  let destination: string | undefined;
  let ownsDestination = false;
  try {
    let source = options.source;
    let registrar: string | undefined;
    const credentials = await resolveCredentials(env);
    if (!source || options.registrar) {
      registrar = options.registrar ?? credentials.registrar;
      if (
        !registrar ||
        !credentials.registrar ||
        !credentials.token ||
        registrarGitUrl(registrar) !== registrarGitUrl(credentials.registrar)
      ) {
        return failure("NOT_LOGGED_IN", "Run config login for the selected registrar before clone");
      }
      const setup = await fetch(`${registrar.replace(/\/$/, "")}/api/setup`, {
        headers: { authorization: `Bearer ${credentials.token}` },
        redirect: "manual",
      });
      if (setup.status >= 300 && setup.status < 400) {
        return failure("REDIRECT_REFUSED", "Registrar setup redirect refused");
      }
      if (!setup.ok)
        return failure("DISCOVERY_FAILED", `Registrar setup returned HTTP ${setup.status}`);
      const body = (await setup.json()) as { cloneUrl?: unknown; mode?: unknown };
      if (typeof body.cloneUrl !== "string")
        return failure("DISCOVERY_FAILED", "Registrar setup did not provide a clone URL");
      source = body.cloneUrl;
      if (body.mode === "local" && source !== registrarGitUrl(registrar)) {
        return failure(
          "UNSAFE_ENDPOINT",
          "Registrar clone endpoint does not match the allowed Git endpoint",
        );
      }
      if (source !== registrarGitUrl(registrar)) registrar = undefined;
    } else if (credentials.registrar && source === registrarGitUrl(credentials.registrar)) {
      registrar = credentials.registrar;
    }
    if (/^https?:\/\//i.test(source)) {
      const url = new URL(source);
      if (url.username || url.password || url.hash || url.search) {
        return failure(
          "UNSAFE_URL",
          "HTTP clone URLs must not contain credentials, query, or fragment",
        );
      }
    }
    const isRemote =
      /^[a-z][a-z0-9+.-]*:\/\//i.test(source) ||
      (!path.isAbsolute(source) && /^[^/\\:]+(?:@[^/\\:]+)?:/.test(source));
    if (!isRemote) source = path.resolve(cwd, source);
    destination = path.resolve(
      cwd,
      options.destination ?? path.basename(source).replace(/\.git$/, ""),
    );
    await fs.mkdir(path.dirname(destination), { recursive: true });
    const existing = await fs.lstat(destination).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (existing)
      return failure(
        "DESTINATION_OCCUPIED",
        "Clone destination already exists; choose an unoccupied directory",
      );
    await fs.mkdir(destination);
    ownsDestination = true;
    const args = ["clone", "--origin", "origin"];
    if (registrar) {
      const helper = `!${[process.execPath, helperPath(), "--registrar", registrar, "--url", source].map(shellQuote).join(" ")}`;
      for (const config of [
        `credential.${source}.helper=`,
        `credential.${source}.helper=${helper}`,
        `credential.${source}.useHttpPath=true`,
        `http.${source}.followRedirects=false`,
      ])
        args.push("--config", config);
    }
    args.push("--", source, destination);
    await exec("git", args, {
      cwd,
      env: { ...env, GIT_TERMINAL_PROMPT: "0" },
      maxBuffer: 8 * 1024 * 1024,
    });
    return { ok: true, path: destination, source };
  } catch (error) {
    if (ownsDestination && destination) await fs.rm(destination, { recursive: true, force: true });
    const details = error as { stderr?: string; message?: string };
    if (
      /(?:The requested URL returned error: 30[12378]\b|^fatal: unable to update url base from redirection)/im.test(
        details.stderr ?? details.message ?? "",
      )
    ) {
      return failure("REDIRECT_REFUSED", "Git clone redirect refused");
    }
    return failure(
      "CLONE_FAILED",
      "Repository clone failed; check the source, destination permissions, and authentication",
    );
  }
};
