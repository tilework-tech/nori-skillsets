import semver from "semver";

import { resolveCredentials } from "./credentials.js";
import type { UnitType } from "./manifest.js";
import { validateUnitName } from "./names.js";

export type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;

export type DownloadSpec = {
  name: string;
  version: string | undefined;
};

export type ParseSpecResult = { ok: true; spec: DownloadSpec } | { ok: false; message: string };

export const parseDownloadSpec = (input: string): ParseSpecResult => {
  if (input.length === 0) {
    return { ok: false, message: "unit specifier must not be empty" };
  }

  const atIndex = input.lastIndexOf("@");
  if (atIndex === -1) {
    return { ok: true, spec: { name: input, version: undefined } };
  }
  if (atIndex === 0) {
    return { ok: false, message: "unit specifier must include a name before the @" };
  }
  if (atIndex === input.length - 1) {
    return { ok: false, message: "version after @ must not be empty" };
  }

  const name = input.slice(0, atIndex);
  const version = input.slice(atIndex + 1);

  if (version === "latest") {
    return { ok: true, spec: { name, version: undefined } };
  }

  if (semver.valid(version) !== version) {
    return {
      ok: false,
      message:
        `${JSON.stringify(version)} is not an exact version like "1.2.0"; ` +
        `ranges such as "^1.0.0" are not accepted`,
    };
  }

  return { ok: true, spec: { name, version } };
};

export type Packument = {
  name: string;
  type: UnitType;
  versions: Record<string, { version: string; dist?: { tarball?: string; shasum?: string } }>;
  "dist-tags"?: Record<string, string>;
};

export type ResolveResult =
  | {
      ok: true;
      name: string;
      type: UnitType;
      version: string;
      tarballUrl: string;
      shasum: string | undefined;
    }
  | { ok: false; code: ResolveFailureCode; message: string; suggestions: string[] };

export type ResolveFailureCode =
  | "NOT_LOGGED_IN"
  | "INVALID_NAME"
  | "NOT_FOUND"
  | "VERSION_NOT_FOUND"
  | "NO_TARBALL"
  | "NETWORK_ERROR";

const UNIT_TYPE_ENDPOINTS: Array<{ type: UnitType; path: string }> = [
  { type: "skillset", path: "skillsets" },
  { type: "skill", path: "skills" },
  { type: "subagent", path: "subagents" },
];

export const resolveUnit = async (
  spec: DownloadSpec,
  env: NodeJS.ProcessEnv = process.env,
  fetcher: Fetcher = fetch,
): Promise<ResolveResult> => {
  const nameProblems = validateUnitName(spec.name);
  if (nameProblems.length > 0) {
    return {
      ok: false,
      code: "INVALID_NAME",
      message: `${JSON.stringify(spec.name)} does not name a unit: ${nameProblems.join("; ")}`,
      suggestions: [],
    };
  }

  const credentials = await resolveCredentials(env);
  if (!credentials.registrar || !credentials.token) {
    return {
      ok: false,
      code: "NOT_LOGGED_IN",
      message: "not logged in — run `nori-skillsets login` first",
      suggestions: [],
    };
  }

  const headers: Record<string, string> = {
    authorization: `Bearer ${credentials.token}`,
  };

  let packument: Packument | undefined;
  let firstHttpError: { status: number; url: string } | undefined;
  for (const endpoint of UNIT_TYPE_ENDPOINTS) {
    const url = `${credentials.registrar}/api/${endpoint.path}/${spec.name}`;
    let response: Response;
    try {
      response = await fetcher(url, { headers });
    } catch (err) {
      return {
        ok: false,
        code: "NETWORK_ERROR",
        message: `network error fetching ${url}: ${(err as Error).message}`,
        suggestions: [],
      };
    }
    if (response.status === 404) {
      continue;
    }
    if (!response.ok) {
      firstHttpError ??= { status: response.status, url };
      continue;
    }
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      firstHttpError ??= { status: response.status, url };
      continue;
    }
    packument = body as Packument;
    packument.type = endpoint.type as UnitType;
    break;
  }

  if (!packument) {
    if (firstHttpError) {
      return {
        ok: false,
        code: "NETWORK_ERROR",
        message: `${firstHttpError.url} responded with HTTP ${firstHttpError.status}`,
        suggestions: [],
      };
    }
    return {
      ok: false,
      code: "NOT_FOUND",
      message: `${JSON.stringify(spec.name)} was not found on ${credentials.registrar}`,
      suggestions: [],
    };
  }

  const resolvedVersion =
    spec.version ?? packument["dist-tags"]?.latest ?? Object.keys(packument.versions).pop();

  if (!resolvedVersion || !packument.versions[resolvedVersion]) {
    return {
      ok: false,
      code: "VERSION_NOT_FOUND",
      message:
        `version ${JSON.stringify(spec.version)} of ${JSON.stringify(spec.name)} was not found; ` +
        `available versions: ${Object.keys(packument.versions).join(", ")}`,
      suggestions: Object.keys(packument.versions),
    };
  }

  const versionEntry = packument.versions[resolvedVersion];
  const tarballUrl = versionEntry.dist?.tarball;
  if (!tarballUrl) {
    return {
      ok: false,
      code: "NO_TARBALL",
      message: `${spec.name}@${resolvedVersion} has no tarball URL in its packument`,
      suggestions: [],
    };
  }

  return {
    ok: true,
    name: spec.name,
    type: packument.type,
    version: resolvedVersion,
    tarballUrl,
    shasum: versionEntry.dist?.shasum,
  };
};

// ---------------------------------------------------------------------------
// searchUnits
// ---------------------------------------------------------------------------

export type SearchHit = {
  name: string;
  type: UnitType;
  description: string;
};

export type SearchFailureCode = "NOT_LOGGED_IN" | "NETWORK_ERROR";

export type SearchResult =
  | { ok: true; hits: SearchHit[]; query: string }
  | { ok: false; code: SearchFailureCode; message: string };

export type SearchOptions = {
  query: string;
  type?: UnitType;
  limit?: number;
};

export const searchUnits = async (
  options: SearchOptions,
  env: NodeJS.ProcessEnv = process.env,
  fetcher: Fetcher = fetch,
): Promise<SearchResult> => {
  const credentials = await resolveCredentials(env);
  if (!credentials.registrar || !credentials.token) {
    return {
      ok: false,
      code: "NOT_LOGGED_IN",
      message: "not logged in — run `nori-skillsets login` first",
    };
  }

  const headers: Record<string, string> = {
    authorization: `Bearer ${credentials.token}`,
  };

  const endpoints = options.type
    ? UNIT_TYPE_ENDPOINTS.filter((e) => e.type === options.type)
    : UNIT_TYPE_ENDPOINTS;

  const params = new URLSearchParams({ q: options.query });
  if (options.limit !== undefined) {
    params.set("limit", String(options.limit));
  }

  const hits: SearchHit[] = [];
  let lastError: { status: number; url: string } | undefined;
  let hadSuccess = false;

  const results = await Promise.allSettled(
    endpoints.map(async (endpoint) => {
      const url = `${credentials.registrar}/api/${endpoint.path}/search?${params}`;
      const response = await fetcher(url, { headers });
      if (!response.ok) {
        lastError = { status: response.status, url };
        return;
      }
      const body = (await response.json()) as Array<{ name: string; description: string }>;
      hadSuccess = true;
      for (const item of body) {
        hits.push({
          name: item.name,
          type: endpoint.type as UnitType,
          description: item.description,
        });
      }
    }),
  );

  const networkError = results.find((r) => r.status === "rejected");
  if (networkError && !hadSuccess) {
    return {
      ok: false,
      code: "NETWORK_ERROR",
      message: `network error: ${(networkError as PromiseRejectedResult).reason?.message ?? "unknown"}`,
    };
  }

  if (!hadSuccess && lastError) {
    return {
      ok: false,
      code: "NETWORK_ERROR",
      message: `${lastError.url} responded with HTTP ${lastError.status}`,
    };
  }

  return { ok: true, hits, query: options.query };
};

// ---------------------------------------------------------------------------
// fetchTarball
// ---------------------------------------------------------------------------

export type FetchTarballResult =
  | { ok: true; buffer: Buffer }
  | { ok: false; code: "NETWORK_ERROR" | "HTTP_ERROR"; message: string };

// ---------------------------------------------------------------------------
// resolveForPublish
// ---------------------------------------------------------------------------

export type ResolvedDep = {
  version: string;
  sha: string;
};

export type ResolveForPublishResult =
  | { ok: true; resolved: Record<string, ResolvedDep> }
  | { ok: false; code: "NOT_LOGGED_IN" | "NETWORK_ERROR" | "RESOLVE_ERROR"; message: string };

export type ResolveForPublishOptions = {
  unit: string;
  version: string;
  dependencies?: { skills?: Record<string, string>; subagents?: Record<string, string> };
};

export const resolveForPublish = async (
  options: ResolveForPublishOptions,
  env: NodeJS.ProcessEnv = process.env,
  fetcher: Fetcher = fetch,
): Promise<ResolveForPublishResult> => {
  const credentials = await resolveCredentials(env);
  if (!credentials.registrar || !credentials.token) {
    return {
      ok: false,
      code: "NOT_LOGGED_IN",
      message: "not logged in — run `nori-skillsets login` first",
    };
  }

  const url = `${credentials.registrar}/api/resolve`;
  const headers: Record<string, string> = {
    authorization: `Bearer ${credentials.token}`,
    "content-type": "application/json",
  };

  const body = JSON.stringify({
    unit: options.unit,
    version: options.version,
    dependencies: options.dependencies,
  });

  let response: Response;
  try {
    response = await fetcher(url, { method: "POST", headers, body });
  } catch (err) {
    return {
      ok: false,
      code: "NETWORK_ERROR",
      message: `network error calling ${url}: ${(err as Error).message}`,
    };
  }

  if (!response.ok) {
    return {
      ok: false,
      code: "RESOLVE_ERROR",
      message: `${url} responded with HTTP ${response.status}`,
    };
  }

  let result: unknown;
  try {
    result = await response.json();
  } catch {
    return {
      ok: false,
      code: "NETWORK_ERROR",
      message: `invalid JSON from ${url}`,
    };
  }

  const typed = result as { resolved?: Record<string, ResolvedDep> };
  return { ok: true, resolved: typed.resolved ?? {} };
};

// ---------------------------------------------------------------------------
// requestTag
// ---------------------------------------------------------------------------

export type RequestTagResult =
  | { ok: true }
  | { ok: false; code: "NOT_LOGGED_IN" | "NETWORK_ERROR" | "TAG_ERROR"; message: string };

export type RequestTagOptions = {
  unit: string;
  version: string;
};

export const requestTag = async (
  options: RequestTagOptions,
  env: NodeJS.ProcessEnv = process.env,
  fetcher: Fetcher = fetch,
): Promise<RequestTagResult> => {
  const credentials = await resolveCredentials(env);
  if (!credentials.registrar || !credentials.token) {
    return {
      ok: false,
      code: "NOT_LOGGED_IN",
      message: "not logged in — run `nori-skillsets login` first",
    };
  }

  const url = `${credentials.registrar}/api/publish/tag`;
  const headers: Record<string, string> = {
    authorization: `Bearer ${credentials.token}`,
    "content-type": "application/json",
  };

  const body = JSON.stringify({
    unit: options.unit,
    version: options.version,
  });

  let response: Response;
  try {
    response = await fetcher(url, { method: "POST", headers, body });
  } catch (err) {
    return {
      ok: false,
      code: "NETWORK_ERROR",
      message: `network error calling ${url}: ${(err as Error).message}`,
    };
  }

  if (!response.ok) {
    return {
      ok: false,
      code: "TAG_ERROR",
      message: `${url} responded with HTTP ${response.status}`,
    };
  }

  return { ok: true };
};

// ---------------------------------------------------------------------------
// fetchTarball
// ---------------------------------------------------------------------------

export const fetchTarball = async (
  url: string,
  token: string | undefined,
  fetcher: Fetcher = fetch,
): Promise<FetchTarballResult> => {
  const headers: Record<string, string> = {};
  if (token) {
    headers.authorization = `Bearer ${token}`;
  }

  let response: Response;
  try {
    response = await fetcher(url, { headers });
  } catch (err) {
    return {
      ok: false,
      code: "NETWORK_ERROR",
      message: `network error fetching ${url}: ${(err as Error).message}`,
    };
  }

  if (!response.ok) {
    return {
      ok: false,
      code: "HTTP_ERROR",
      message: `${url} responded with ${response.status}`,
    };
  }

  let arrayBuffer: ArrayBuffer;
  try {
    arrayBuffer = await response.arrayBuffer();
  } catch (err) {
    return {
      ok: false,
      code: "NETWORK_ERROR",
      message: `error reading response from ${url}: ${(err as Error).message}`,
    };
  }
  return {
    ok: true,
    buffer: Buffer.from(arrayBuffer),
  };
};
