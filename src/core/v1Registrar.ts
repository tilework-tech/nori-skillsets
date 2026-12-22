/**
 * Read-only client for a v1 nori-registrar (`<org>.noriskillsets.dev`), used only by `migrate-v1`.
 *
 * It lists every skillset, skill and subagent the org's registry shows, reads each one's
 * `dist-tags.latest` from its packument, and downloads that version's tarball. It never writes.
 *
 * Credentials come from `--v1-registrar` / `NORI_V1_REGISTRAR` and `NORI_V1_TOKEN` (an org API key
 * `nori_<org>_...` or a Firebase ID token), falling back to the v1 CLI's `~/.nori-config.json`.
 */

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import type { V1Kind, V1Package, V1Snapshot } from "./migrateV1.js";
import { readTarGz } from "./tar.js";

export type Fetcher = typeof fetch;

export type V1Credentials = { registrar: string; token: string | undefined; source: string };

const SEGMENT: Record<V1Kind, string> = {
  skillset: "skillsets",
  skill: "skills",
  subagent: "subagents",
};

const PAGE = 100;
const CONCURRENCY = 6;

type V1Config = {
  auth?: {
    organizationUrl?: string;
    apiToken?: string;
    idToken?: string;
    idTokenExpiresAt?: number;
  };
};

/** The v1 registrar and token to read with, or null when nothing names a registrar. */
export const resolveV1Credentials = async (
  options: { registrar?: string },
  env: NodeJS.ProcessEnv,
  now: number = Date.now(),
): Promise<V1Credentials | null> => {
  let config: V1Config;
  const home = env.HOME ?? os.homedir();
  try {
    config = JSON.parse(
      await fs.readFile(path.join(home, ".nori-config.json"), "utf8"),
    ) as V1Config;
  } catch {
    config = {};
  }
  const registrar =
    options.registrar?.trim() || env.NORI_V1_REGISTRAR?.trim() || config.auth?.organizationUrl;
  if (!registrar) return null;
  const envToken = env.NORI_V1_TOKEN?.trim();
  if (envToken)
    return { registrar: trimSlash(registrar), token: envToken, source: "NORI_V1_TOKEN" };
  const sameRegistrar =
    config.auth?.organizationUrl !== undefined &&
    trimSlash(config.auth.organizationUrl) === trimSlash(registrar);
  if (sameRegistrar && config.auth?.apiToken)
    return {
      registrar: trimSlash(registrar),
      token: config.auth.apiToken,
      source: "~/.nori-config.json apiToken",
    };
  if (sameRegistrar && config.auth?.idToken && (config.auth.idTokenExpiresAt ?? 0) > now + 60_000)
    return {
      registrar: trimSlash(registrar),
      token: config.auth.idToken,
      source: "~/.nori-config.json idToken",
    };
  return { registrar: trimSlash(registrar), token: undefined, source: "anonymous" };
};

const trimSlash = (url: string): string => url.replace(/\/+$/, "");

export class V1ReadError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

const getJson = async (
  fetcher: Fetcher,
  url: string,
  token: string | undefined,
): Promise<unknown> => {
  const response = await fetcher(url, {
    headers: token === undefined ? {} : { authorization: `Bearer ${token}` },
  });
  if (!response.ok)
    throw new V1ReadError(
      `${url} answered HTTP ${response.status}${response.status === 401 || response.status === 403 ? " (check the v1 credentials)" : ""}`,
      response.status,
    );
  return response.json();
};

const getBytes = async (
  fetcher: Fetcher,
  url: string,
  token: string | undefined,
): Promise<Buffer> => {
  const response = await fetcher(url, {
    headers: token === undefined ? {} : { authorization: `Bearer ${token}` },
  });
  if (!response.ok)
    throw new V1ReadError(`${url} answered HTTP ${response.status}`, response.status);
  return Buffer.from(await response.arrayBuffer());
};

const listNames = async (
  credentials: V1Credentials,
  kind: V1Kind,
  fetcher: Fetcher,
): Promise<Array<string>> => {
  const names: Array<string> = [];
  for (let offset = 0; ; offset += PAGE) {
    const page = await getJson(
      fetcher,
      `${credentials.registrar}/api/${SEGMENT[kind]}/all?limit=${PAGE}&offset=${offset}`,
      credentials.token,
    );
    if (!Array.isArray(page)) throw new V1ReadError(`the ${SEGMENT[kind]} listing is not a list`);
    for (const row of page as Array<{ name?: unknown }>)
      if (typeof row.name === "string") names.push(row.name);
    if (page.length < PAGE) return [...new Set(names)];
  }
};

type Packument = {
  "dist-tags"?: Record<string, string>;
  versions?: Record<string, { tarballSha?: string; dist?: { shasum?: string } }>;
};

const readLatest = async (
  credentials: V1Credentials,
  kind: V1Kind,
  name: string,
  fetcher: Fetcher,
): Promise<V1Package> => {
  const base = `${credentials.registrar}/api/${SEGMENT[kind]}/${encodeURIComponent(name)}`;
  const packument = (await getJson(fetcher, base, credentials.token)) as Packument;
  const version = packument["dist-tags"]?.latest;
  if (typeof version !== "string")
    throw new V1ReadError(`${kind} ${name} has no latest version on ${credentials.registrar}`);
  const meta = packument.versions?.[version];
  const sha = meta?.tarballSha ?? meta?.dist?.shasum ?? "";
  try {
    const archive = await getBytes(
      fetcher,
      `${base}/tarball/${encodeURIComponent(`${name}-${version}.tgz`)}`,
      credentials.token,
    );
    const { files, skipped } = readTarGz(archive);
    return { kind, name, version, sha, files, skipped };
  } catch (error) {
    if (error instanceof V1ReadError && (error.status === 401 || error.status === 403)) throw error;
    return {
      kind,
      name,
      version,
      sha,
      files: new Map(),
      skipped: [],
      unreadable: `the v1 tarball for ${version} could not be read: ${(error as Error).message}`,
    };
  }
};

/** Runs `work` over `items` with at most `limit` in flight, keeping input order in the result. */
const mapLimited = async <T, R>(
  items: ReadonlyArray<T>,
  limit: number,
  work: (item: T) => Promise<R>,
): Promise<Array<R>> => {
  const results = new Array<R>(items.length);
  let next = 0;
  const lanes = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const position = next++;
      results[position] = await work(items[position] as T);
    }
  });
  await Promise.all(lanes);
  return results;
};

/** Every skillset, skill and subagent the org's v1 registry lists, each at its latest version. */
export const readV1Snapshot = async (
  credentials: V1Credentials,
  fetcher: Fetcher = fetch,
): Promise<V1Snapshot> => {
  // One unreadable package (a missing tarball, an invalid archive) becomes that unit's
  // `cannot-convert`; refused credentials and unreadable listings still stop the whole run.
  const readOne = (kind: V1Kind, name: string): Promise<V1Package> =>
    readLatest(credentials, kind, name, fetcher).catch((error: unknown) => {
      if (error instanceof V1ReadError && (error.status === 401 || error.status === 403))
        throw error;
      return {
        kind,
        name,
        version: "unknown",
        sha: "",
        files: new Map(),
        skipped: [],
        unreadable: `the latest v1 version could not be read: ${(error as Error).message}`,
      };
    });
  const read = async (kind: V1Kind): Promise<Array<V1Package>> =>
    mapLimited(await listNames(credentials, kind, fetcher), CONCURRENCY, (name) =>
      readOne(kind, name),
    );
  return {
    skills: await read("skill"),
    subagents: await read("subagent"),
    skillsets: await read("skillset"),
  };
};
