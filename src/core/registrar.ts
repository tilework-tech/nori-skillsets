import semver from "semver";

import { resolveCredentials } from "./credentials.js";
import type { UnitType } from "./manifest.js";
import { validateUnitName } from "./names.js";

export type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;

// ---------------------------------------------------------------------------
// parseDownloadSpec (unchanged)
// ---------------------------------------------------------------------------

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

// ---------------------------------------------------------------------------
// resolveUnit — GET /units/<type>/<name>
// ---------------------------------------------------------------------------

export type CloneInfo = {
  url: string;
  paths?: string[];
};

export type UnitDetail = {
  path: string;
  type: UnitType;
  name: string;
  state: string;
  versions: string[];
  description?: string;
  clone?: CloneInfo;
};

export type ResolveFailureCode =
  "NOT_LOGGED_IN" | "INVALID_NAME" | "NOT_FOUND" | "VERSION_NOT_FOUND" | "NETWORK_ERROR";

export type ResolveResult =
  | {
      ok: true;
      name: string;
      type: UnitType;
      version: string;
      versions: string[];
      clone?: CloneInfo;
    }
  | { ok: false; code: ResolveFailureCode; message: string; suggestions: string[] };

const UNIT_TYPE_PATHS: UnitType[] = ["skillset", "skill", "subagent"];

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

  let unitData:
    | {
        path: string;
        type: string;
        name: string;
        state: string;
        versions: string[];
        description?: string;
        clone?: { url: string; paths?: string[] };
      }
    | undefined;
  let firstHttpError: { status: number; url: string } | undefined;

  for (const unitType of UNIT_TYPE_PATHS) {
    const url = `${credentials.registrar}/units/${unitType}/${spec.name}`;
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
    const envelope = body as {
      unit?: {
        path: string;
        type: string;
        name: string;
        state: string;
        versions: string[];
        description?: string;
        clone?: { url: string; paths?: string[] };
      };
    };
    if (envelope.unit) {
      unitData = envelope.unit;
      break;
    }
  }

  if (!unitData) {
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

  const allVersions = unitData.versions ?? [];
  const resolvedVersion = spec.version ?? allVersions[allVersions.length - 1];

  if (!resolvedVersion || !allVersions.includes(resolvedVersion)) {
    return {
      ok: false,
      code: "VERSION_NOT_FOUND",
      message:
        `version ${JSON.stringify(spec.version)} of ${JSON.stringify(spec.name)} was not found; ` +
        `available versions: ${allVersions.join(", ")}`,
      suggestions: allVersions,
    };
  }

  return {
    ok: true,
    name: unitData.name,
    type: unitData.type as UnitType,
    version: resolvedVersion,
    versions: allVersions,
    clone: unitData.clone,
  };
};

// ---------------------------------------------------------------------------
// searchUnits — GET /search?q=<query>&state=<state>
// ---------------------------------------------------------------------------

export type SearchHit = {
  name: string;
  type: UnitType;
  description: string;
  excerpt?: string | null;
  state?: string;
  versions?: string[];
};

export type SearchFailureCode = "NOT_LOGGED_IN" | "NETWORK_ERROR";

export type SearchResult =
  | {
      ok: true;
      hits: SearchHit[];
      query: string;
      truncated: boolean;
      commit?: string;
      highlight?: string;
    }
  | { ok: false; code: SearchFailureCode; message: string };

export type SearchOptions = {
  query: string;
  type?: UnitType;
  state?: string;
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

  const params = new URLSearchParams();
  if (options.query) {
    params.set("q", options.query);
  }
  params.set("state", options.state ?? "published");

  const url = `${credentials.registrar}/search?${params}`;
  let response: Response;
  try {
    response = await fetcher(url, { headers });
  } catch (err) {
    return {
      ok: false,
      code: "NETWORK_ERROR",
      message: `network error: ${(err as Error).message}`,
    };
  }

  if (!response.ok) {
    return {
      ok: false,
      code: "NETWORK_ERROR",
      message: `${url} responded with HTTP ${response.status}`,
    };
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return {
      ok: false,
      code: "NETWORK_ERROR",
      message: `invalid JSON from ${url}`,
    };
  }

  const envelope = body as {
    commit?: string;
    results: Array<{
      path: string;
      type: string;
      name: string;
      state: string;
      versions: string[];
      description?: string;
      excerpt?: string | null;
    }>;
    truncated: boolean;
    highlight?: string;
  };

  let hits: SearchHit[] = (envelope.results ?? []).map((r) => ({
    name: r.name,
    type: r.type as UnitType,
    description: r.description ?? "",
    excerpt: r.excerpt,
    state: r.state,
    versions: r.versions,
  }));

  if (options.type) {
    hits = hits.filter((h) => h.type === options.type);
  }

  if (options.limit && hits.length > options.limit) {
    hits = hits.slice(0, options.limit);
  }

  return {
    ok: true,
    hits,
    query: options.query,
    truncated: envelope.truncated ?? false,
    commit: envelope.commit,
    highlight: envelope.highlight,
  };
};

// ---------------------------------------------------------------------------
// publishToRegistrar — POST /publish
// ---------------------------------------------------------------------------

export type PublishRegistrarFailureCode = "NOT_LOGGED_IN" | "NETWORK_ERROR" | "PUBLISH_ERROR";

export type PublishRegistrarResult =
  | { ok: true; unit: string; version: string; tag: string; commit: string; created: boolean }
  | { ok: false; code: PublishRegistrarFailureCode; message: string };

export type PublishRegistrarOptions = {
  unit: string;
};

export const publishToRegistrar = async (
  options: PublishRegistrarOptions,
  env: NodeJS.ProcessEnv = process.env,
  fetcher: Fetcher = fetch,
): Promise<PublishRegistrarResult> => {
  const credentials = await resolveCredentials(env);
  if (!credentials.registrar || !credentials.token) {
    return {
      ok: false,
      code: "NOT_LOGGED_IN",
      message: "not logged in — run `nori-skillsets login` first",
    };
  }

  const url = `${credentials.registrar}/publish`;
  const headers: Record<string, string> = {
    authorization: `Bearer ${credentials.token}`,
    "content-type": "application/json",
  };

  let response: Response;
  try {
    response = await fetcher(url, {
      method: "POST",
      headers,
      body: JSON.stringify({ unit: options.unit }),
    });
  } catch (err) {
    return {
      ok: false,
      code: "NETWORK_ERROR",
      message: `network error calling ${url}: ${(err as Error).message}`,
    };
  }

  if (!response.ok) {
    let errorMessage = `${url} responded with HTTP ${response.status}`;
    try {
      const errorBody = (await response.json()) as { error?: { message?: string } };
      if (errorBody.error?.message) {
        errorMessage = errorBody.error.message;
      }
    } catch {
      // use default message
    }
    return {
      ok: false,
      code: "PUBLISH_ERROR",
      message: errorMessage,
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

  const typed = result as {
    unit: string;
    version: string;
    tag: string;
    commit: string;
    created: boolean;
  };

  return {
    ok: true,
    unit: typed.unit,
    version: typed.version,
    tag: typed.tag,
    commit: typed.commit,
    created: typed.created,
  };
};

// ---------------------------------------------------------------------------
// submitToRegistrar — POST /submit
// ---------------------------------------------------------------------------

export type SubmitRegistrarFailureCode = "NOT_LOGGED_IN" | "NETWORK_ERROR" | "SUBMIT_ERROR";

export type SubmitRegistrarResult =
  | {
      ok: true;
      unit: string;
      branch: string;
      commit: string;
      created: boolean;
      pullRequest: { number: number; url: string };
    }
  | { ok: false; code: SubmitRegistrarFailureCode; message: string };

export type SubmitRegistrarOptions = {
  unit: string;
  files: Record<string, string>;
};

export const submitToRegistrar = async (
  options: SubmitRegistrarOptions,
  env: NodeJS.ProcessEnv = process.env,
  fetcher: Fetcher = fetch,
): Promise<SubmitRegistrarResult> => {
  const credentials = await resolveCredentials(env);
  if (!credentials.registrar || !credentials.token) {
    return {
      ok: false,
      code: "NOT_LOGGED_IN",
      message: "not logged in — run `nori-skillsets login` first",
    };
  }

  const url = `${credentials.registrar}/submit`;
  const headers: Record<string, string> = {
    authorization: `Bearer ${credentials.token}`,
    "content-type": "application/json",
  };

  let response: Response;
  try {
    response = await fetcher(url, {
      method: "POST",
      headers,
      body: JSON.stringify({ unit: options.unit, files: options.files }),
    });
  } catch (err) {
    return {
      ok: false,
      code: "NETWORK_ERROR",
      message: `network error calling ${url}: ${(err as Error).message}`,
    };
  }

  if (!response.ok) {
    let errorMessage = `${url} responded with HTTP ${response.status}`;
    try {
      const errorBody = (await response.json()) as { error?: { message?: string } };
      if (errorBody.error?.message) {
        errorMessage = errorBody.error.message;
      }
    } catch {
      // use default message
    }
    return {
      ok: false,
      code: "SUBMIT_ERROR",
      message: errorMessage,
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

  const typed = result as {
    unit: string;
    branch: string;
    commit: string;
    created: boolean;
    pullRequest: { number: number; url: string };
  };

  return {
    ok: true,
    unit: typed.unit,
    branch: typed.branch,
    commit: typed.commit,
    created: typed.created,
    pullRequest: typed.pullRequest,
  };
};

// ---------------------------------------------------------------------------
// fetchArchive — GET /units/<type>/<name>/archive?version=X
// ---------------------------------------------------------------------------

export type FetchArchiveResult =
  | { ok: true; buffer: Buffer }
  | { ok: false; code: "NOT_LOGGED_IN" | "NETWORK_ERROR" | "HTTP_ERROR"; message: string };

export const fetchArchive = async (
  type: string,
  name: string,
  version: string,
  env: NodeJS.ProcessEnv = process.env,
  fetcher: Fetcher = fetch,
): Promise<FetchArchiveResult> => {
  const credentials = await resolveCredentials(env);
  if (!credentials.registrar || !credentials.token) {
    return {
      ok: false,
      code: "NOT_LOGGED_IN",
      message: "not logged in — run `nori-skillsets login` first",
    };
  }

  const params = new URLSearchParams({ version });
  const url = `${credentials.registrar}/units/${type}/${name}/archive?${params}`;
  const headers: Record<string, string> = {
    authorization: `Bearer ${credentials.token}`,
  };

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

// ---------------------------------------------------------------------------
// fetchUnitDeps — GET /units/<type>/<name>/deps
// ---------------------------------------------------------------------------

export type DepsEntry = {
  path: string;
  type: string | null;
  name: string | null;
  relation: "direct" | "indirect";
  floor?: string;
  version: string | null;
  sha: string | null;
  state: string | null;
};

export type FetchDepsFailureCode = "NOT_LOGGED_IN" | "NOT_FOUND" | "NETWORK_ERROR";

export type FetchDepsResult =
  | { ok: true; unit: string; commit: string; dependencies: DepsEntry[] }
  | { ok: false; code: FetchDepsFailureCode; message: string };

export const fetchUnitDeps = async (
  type: string,
  name: string,
  env: NodeJS.ProcessEnv = process.env,
  fetcher: Fetcher = fetch,
): Promise<FetchDepsResult> => {
  const credentials = await resolveCredentials(env);
  if (!credentials.registrar || !credentials.token) {
    return {
      ok: false,
      code: "NOT_LOGGED_IN",
      message: "not logged in — run `nori-skillsets login` first",
    };
  }

  const url = `${credentials.registrar}/units/${type}/${name}/deps`;
  const headers: Record<string, string> = {
    authorization: `Bearer ${credentials.token}`,
  };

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

  if (response.status === 404) {
    return {
      ok: false,
      code: "NOT_FOUND",
      message: `${url} returned 404`,
    };
  }

  if (!response.ok) {
    return {
      ok: false,
      code: "NETWORK_ERROR",
      message: `${url} responded with HTTP ${response.status}`,
    };
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return {
      ok: false,
      code: "NETWORK_ERROR",
      message: `invalid JSON from ${url}`,
    };
  }

  const typed = body as { unit: string; commit: string; dependencies: DepsEntry[] };

  return {
    ok: true,
    unit: typed.unit,
    commit: typed.commit,
    dependencies: typed.dependencies ?? [],
  };
};

// ---------------------------------------------------------------------------
// fetchTarball (unchanged — generic URL → buffer fetch)
// ---------------------------------------------------------------------------

export type FetchTarballResult =
  | { ok: true; buffer: Buffer }
  | { ok: false; code: "NETWORK_ERROR" | "HTTP_ERROR"; message: string };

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
