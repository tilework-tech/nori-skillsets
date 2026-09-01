import { afterEach, beforeEach, describe, expect, test } from "vitest";

import {
  parseDownloadSpec,
  resolveUnit,
  searchUnits,
  publishToRegistrar,
  submitToRegistrar,
  fetchArchive,
  fetchUnitDeps,
  fetchTarball,
  type Fetcher,
} from "./registrar.js";
import { saveCredentials } from "./credentials.js";
import { makeTmpHome, type TmpHome } from "../testing/tmpHome.js";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const unitEnvelope = (
  name: string,
  type: string,
  versions: string[],
  extra: Record<string, unknown> = {},
) => ({
  unit: {
    path: `${type}s/${name}`,
    type,
    name,
    state: "published",
    versions,
    ...extra,
  },
});

const stubFetcher = (responses: Record<string, object | number>): Fetcher => {
  return async (url: string) => {
    const match = Object.entries(responses).find(([pattern]) => url.includes(pattern));
    if (!match) {
      return new Response(JSON.stringify({ error: { code: "not_found", message: "not found" } }), {
        status: 404,
      });
    }
    const [, value] = match;
    if (typeof value === "number") {
      return new Response(JSON.stringify({ error: { code: "error", message: "error" } }), {
        status: value,
      });
    }
    return new Response(JSON.stringify(value), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
};

// ---------------------------------------------------------------------------
// parseDownloadSpec
// ---------------------------------------------------------------------------

describe("parseDownloadSpec", () => {
  test("parses a bare name with no version", () => {
    const result = parseDownloadSpec("my-skillset");
    expect(result).toEqual({ ok: true, spec: { name: "my-skillset", version: undefined } });
  });

  test("parses name@version", () => {
    const result = parseDownloadSpec("my-skillset@1.2.3");
    expect(result).toEqual({ ok: true, spec: { name: "my-skillset", version: "1.2.3" } });
  });

  test("parses name@latest as undefined version", () => {
    const result = parseDownloadSpec("my-skillset@latest");
    expect(result).toEqual({ ok: true, spec: { name: "my-skillset", version: undefined } });
  });

  test("rejects empty input", () => {
    const result = parseDownloadSpec("");
    expect(result.ok).toBe(false);
  });

  test("rejects name with trailing @", () => {
    const result = parseDownloadSpec("my-skillset@");
    expect(result.ok).toBe(false);
  });

  test("rejects invalid version in name@version", () => {
    const result = parseDownloadSpec("my-skillset@not-semver");
    expect(result.ok).toBe(false);
  });

  test("rejects version ranges", () => {
    const result = parseDownloadSpec("my-skillset@^1.0.0");
    expect(result.ok).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// resolveUnit — GET /units/<type>/<name>
// ---------------------------------------------------------------------------

describe("resolveUnit", () => {
  let tmp: TmpHome;

  beforeEach(async () => {
    tmp = await makeTmpHome();
  });

  afterEach(async () => {
    await tmp.cleanup();
  });

  test("fails with NOT_LOGGED_IN when no credentials are stored", async () => {
    const result = await resolveUnit({ name: "my-skillset", version: undefined }, tmp.env);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("NOT_LOGGED_IN");
    }
  });

  test("resolves a skillset from GET /units/skillset/<name>", async () => {
    await saveCredentials({ registrar: "https://noriskillsets.dev", token: "tok" }, tmp.env);
    const fetcher = stubFetcher({
      "/units/skillset/my-skillset": unitEnvelope("my-skillset", "skillset", ["1.0.0"]),
    });

    const result = await resolveUnit({ name: "my-skillset", version: undefined }, tmp.env, fetcher);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.name).toBe("my-skillset");
      expect(result.type).toBe("skillset");
      expect(result.version).toBe("1.0.0");
    }
  });

  test("tries skill endpoint when skillset returns 404", async () => {
    await saveCredentials({ registrar: "https://noriskillsets.dev", token: "tok" }, tmp.env);
    const fetcher = stubFetcher({
      "/units/skill/my-skill": unitEnvelope("my-skill", "skill", ["2.0.0"]),
    });

    const result = await resolveUnit({ name: "my-skill", version: undefined }, tmp.env, fetcher);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.type).toBe("skill");
    }
  });

  test("tries subagent endpoint when skillset and skill return 404", async () => {
    await saveCredentials({ registrar: "https://noriskillsets.dev", token: "tok" }, tmp.env);
    const fetcher = stubFetcher({
      "/units/subagent/my-agent": unitEnvelope("my-agent", "subagent", ["1.0.0"]),
    });

    const result = await resolveUnit({ name: "my-agent", version: undefined }, tmp.env, fetcher);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.type).toBe("subagent");
    }
  });

  test("returns NOT_FOUND when all type endpoints return 404", async () => {
    await saveCredentials({ registrar: "https://noriskillsets.dev", token: "tok" }, tmp.env);
    const fetcher = stubFetcher({});

    const result = await resolveUnit({ name: "no-such", version: undefined }, tmp.env, fetcher);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("NOT_FOUND");
    }
  });

  test("resolves a specific version when requested", async () => {
    await saveCredentials({ registrar: "https://noriskillsets.dev", token: "tok" }, tmp.env);
    const fetcher = stubFetcher({
      "/units/skillset/my-skillset": unitEnvelope("my-skillset", "skillset", ["1.0.0", "2.0.0"]),
    });

    const result = await resolveUnit({ name: "my-skillset", version: "1.0.0" }, tmp.env, fetcher);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.version).toBe("1.0.0");
    }
  });

  test("resolves latest version when no version specified", async () => {
    await saveCredentials({ registrar: "https://noriskillsets.dev", token: "tok" }, tmp.env);
    const fetcher = stubFetcher({
      "/units/skillset/my-skillset": unitEnvelope("my-skillset", "skillset", ["1.0.0", "2.0.0"]),
    });

    const result = await resolveUnit({ name: "my-skillset", version: undefined }, tmp.env, fetcher);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.version).toBe("2.0.0");
    }
  });

  test("returns VERSION_NOT_FOUND when the requested version does not exist", async () => {
    await saveCredentials({ registrar: "https://noriskillsets.dev", token: "tok" }, tmp.env);
    const fetcher = stubFetcher({
      "/units/skillset/my-skillset": unitEnvelope("my-skillset", "skillset", ["1.0.0"]),
    });

    const result = await resolveUnit({ name: "my-skillset", version: "9.9.9" }, tmp.env, fetcher);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("VERSION_NOT_FOUND");
      expect(result.suggestions).toContain("1.0.0");
    }
  });

  test("sends Authorization header with the token", async () => {
    await saveCredentials({ registrar: "https://noriskillsets.dev", token: "my-secret" }, tmp.env);
    let capturedHeaders: Headers | undefined;
    const fetcher: Fetcher = async (_url, init) => {
      capturedHeaders = new Headers(init?.headers);
      return new Response(JSON.stringify(unitEnvelope("my-skillset", "skillset", ["1.0.0"])), {
        status: 200,
      });
    };

    await resolveUnit({ name: "my-skillset", version: undefined }, tmp.env, fetcher);
    expect(capturedHeaders?.get("authorization")).toBe("Bearer my-secret");
  });

  test("uses registrar URL from credentials", async () => {
    await saveCredentials({ registrar: "https://custom.registry.dev", token: "tok" }, tmp.env);
    let capturedUrl = "";
    const fetcher: Fetcher = async (url) => {
      capturedUrl = url;
      return new Response(JSON.stringify({ error: { code: "not_found" } }), { status: 404 });
    };

    await resolveUnit({ name: "my-skillset", version: undefined }, tmp.env, fetcher);
    expect(capturedUrl).toMatch(/^https:\/\/custom\.registry\.dev/);
  });

  test("returns INVALID_NAME for names that fail validation", async () => {
    await saveCredentials({ registrar: "https://noriskillsets.dev", token: "tok" }, tmp.env);
    const result = await resolveUnit({ name: "INVALID", version: undefined }, tmp.env);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("INVALID_NAME");
    }
  });

  test("returns NETWORK_ERROR when fetch throws", async () => {
    await saveCredentials({ registrar: "https://noriskillsets.dev", token: "tok" }, tmp.env);
    const fetcher: Fetcher = async () => {
      throw new Error("network failure");
    };

    const result = await resolveUnit({ name: "my-skillset", version: undefined }, tmp.env, fetcher);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("NETWORK_ERROR");
    }
  });

  test("returns NETWORK_ERROR when all endpoints return non-404 errors", async () => {
    await saveCredentials({ registrar: "https://noriskillsets.dev", token: "tok" }, tmp.env);
    const fetcher = stubFetcher({
      "/units/skillset/my-skillset": 500,
      "/units/skill/my-skillset": 500,
      "/units/subagent/my-skillset": 500,
    });

    const result = await resolveUnit({ name: "my-skillset", version: undefined }, tmp.env, fetcher);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("NETWORK_ERROR");
      expect(result.message).toContain("500");
    }
  });

  test("returns NETWORK_ERROR when response body is invalid JSON", async () => {
    await saveCredentials({ registrar: "https://noriskillsets.dev", token: "tok" }, tmp.env);
    const fetcher: Fetcher = async () =>
      new Response("not json", { status: 200, headers: { "content-type": "application/json" } });

    const result = await resolveUnit({ name: "my-skillset", version: undefined }, tmp.env, fetcher);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("NETWORK_ERROR");
    }
  });

  test("returns clone info when unit detail includes a clone field", async () => {
    await saveCredentials({ registrar: "https://noriskillsets.dev", token: "tok" }, tmp.env);
    const fetcher = stubFetcher({
      "/units/skillset/my-skillset": unitEnvelope("my-skillset", "skillset", ["1.0.0"], {
        clone: { url: "https://github.com/org/repo.git", paths: ["skillsets/my-skillset"] },
      }),
    });

    const result = await resolveUnit({ name: "my-skillset", version: undefined }, tmp.env, fetcher);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.clone).toEqual({
        url: "https://github.com/org/repo.git",
        paths: ["skillsets/my-skillset"],
      });
    }
  });

  test("clone is undefined when unit detail has no clone field", async () => {
    await saveCredentials({ registrar: "https://noriskillsets.dev", token: "tok" }, tmp.env);
    const fetcher = stubFetcher({
      "/units/skillset/my-skillset": unitEnvelope("my-skillset", "skillset", ["1.0.0"]),
    });

    const result = await resolveUnit({ name: "my-skillset", version: undefined }, tmp.env, fetcher);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.clone).toBeUndefined();
    }
  });
});

// ---------------------------------------------------------------------------
// searchUnits — GET /search
// ---------------------------------------------------------------------------

describe("searchUnits", () => {
  let tmp: TmpHome;

  beforeEach(async () => {
    tmp = await makeTmpHome();
  });

  afterEach(async () => {
    await tmp.cleanup();
  });

  const searchResponse = (
    results: Array<{ name: string; type: string; description: string }>,
    truncated = false,
  ) => ({
    commit: "abc123",
    results: results.map((r) => ({
      path: `${r.type}s/${r.name}`,
      type: r.type,
      name: r.name,
      state: "published",
      versions: ["1.0.0"],
      description: r.description,
      excerpt: null,
    })),
    truncated,
  });

  test("fails with NOT_LOGGED_IN when no credentials are stored", async () => {
    const result = await searchUnits({ query: "test" }, tmp.env);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("NOT_LOGGED_IN");
    }
  });

  test("calls unified GET /search endpoint and returns results", async () => {
    await saveCredentials({ registrar: "https://noriskillsets.dev", token: "tok" }, tmp.env);
    const fetcher = stubFetcher({
      "/search": searchResponse([
        { name: "alpha", type: "skillset", description: "a skillset" },
        { name: "beta", type: "skill", description: "a skill" },
        { name: "gamma", type: "subagent", description: "a subagent" },
      ]),
    });

    const result = await searchUnits({ query: "test" }, tmp.env, fetcher);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.hits).toHaveLength(3);
      expect(result.hits[0]).toMatchObject({ name: "alpha", type: "skillset" });
      expect(result.hits[1]).toMatchObject({ name: "beta", type: "skill" });
      expect(result.hits[2]).toMatchObject({ name: "gamma", type: "subagent" });
    }
  });

  test("filters results client-side when type is specified", async () => {
    await saveCredentials({ registrar: "https://noriskillsets.dev", token: "tok" }, tmp.env);
    const fetcher = stubFetcher({
      "/search": searchResponse([
        { name: "alpha", type: "skillset", description: "a skillset" },
        { name: "beta", type: "skill", description: "a skill" },
      ]),
    });

    const result = await searchUnits({ query: "test", type: "skill" }, tmp.env, fetcher);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.hits).toHaveLength(1);
      expect(result.hits[0]?.type).toBe("skill");
    }
  });

  test("includes query parameter in URL", async () => {
    await saveCredentials({ registrar: "https://noriskillsets.dev", token: "tok" }, tmp.env);
    let capturedUrl = "";
    const fetcher: Fetcher = async (url) => {
      capturedUrl = url;
      return new Response(JSON.stringify(searchResponse([])), { status: 200 });
    };

    await searchUnits({ query: "my-query" }, tmp.env, fetcher);
    expect(capturedUrl).toContain("q=my-query");
  });

  test("defaults state to published", async () => {
    await saveCredentials({ registrar: "https://noriskillsets.dev", token: "tok" }, tmp.env);
    let capturedUrl = "";
    const fetcher: Fetcher = async (url) => {
      capturedUrl = url;
      return new Response(JSON.stringify(searchResponse([])), { status: 200 });
    };

    await searchUnits({ query: "test" }, tmp.env, fetcher);
    expect(capturedUrl).toContain("state=published");
  });

  test("sends Authorization header with the token", async () => {
    await saveCredentials({ registrar: "https://noriskillsets.dev", token: "my-secret" }, tmp.env);
    let capturedHeaders: Headers | undefined;
    const fetcher: Fetcher = async (_url, init) => {
      capturedHeaders = new Headers(init?.headers);
      return new Response(JSON.stringify(searchResponse([])), { status: 200 });
    };

    await searchUnits({ query: "test" }, tmp.env, fetcher);
    expect(capturedHeaders?.get("authorization")).toBe("Bearer my-secret");
  });

  test("returns empty hits when no results match", async () => {
    await saveCredentials({ registrar: "https://noriskillsets.dev", token: "tok" }, tmp.env);
    const fetcher = stubFetcher({
      "/search": searchResponse([]),
    });

    const result = await searchUnits({ query: "nonexistent" }, tmp.env, fetcher);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.hits).toEqual([]);
      expect(result.query).toBe("nonexistent");
    }
  });

  test("returns NETWORK_ERROR when fetch throws", async () => {
    await saveCredentials({ registrar: "https://noriskillsets.dev", token: "tok" }, tmp.env);
    const fetcher: Fetcher = async () => {
      throw new Error("network failure");
    };

    const result = await searchUnits({ query: "test" }, tmp.env, fetcher);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("NETWORK_ERROR");
    }
  });

  test("returns NETWORK_ERROR on non-200 response", async () => {
    await saveCredentials({ registrar: "https://noriskillsets.dev", token: "tok" }, tmp.env);
    const fetcher = stubFetcher({
      "/search": 500,
    });

    const result = await searchUnits({ query: "test" }, tmp.env, fetcher);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("NETWORK_ERROR");
    }
  });

  test("returns truncated flag from server response", async () => {
    await saveCredentials({ registrar: "https://noriskillsets.dev", token: "tok" }, tmp.env);
    const fetcher = stubFetcher({
      "/search": searchResponse([{ name: "alpha", type: "skillset", description: "a" }], true),
    });

    const result = await searchUnits({ query: "test" }, tmp.env, fetcher);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.truncated).toBe(true);
    }
  });

  test("uses registrar URL from credentials", async () => {
    await saveCredentials({ registrar: "https://custom.registry.dev", token: "tok" }, tmp.env);
    let capturedUrl = "";
    const fetcher: Fetcher = async (url) => {
      capturedUrl = url;
      return new Response(JSON.stringify(searchResponse([])), { status: 200 });
    };

    await searchUnits({ query: "test" }, tmp.env, fetcher);
    expect(capturedUrl).toMatch(/^https:\/\/custom\.registry\.dev/);
  });

  test("returns commit from server response", async () => {
    await saveCredentials({ registrar: "https://noriskillsets.dev", token: "tok" }, tmp.env);
    const fetcher = stubFetcher({
      "/search": {
        commit: "def456",
        results: [
          {
            path: "skillsets/alpha",
            type: "skillset",
            name: "alpha",
            state: "published",
            versions: ["1.0.0"],
            description: "a skillset",
          },
        ],
        truncated: false,
      },
    });

    const result = await searchUnits({ query: "test" }, tmp.env, fetcher);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.commit).toBe("def456");
    }
  });

  test("returns highlight from server response", async () => {
    await saveCredentials({ registrar: "https://noriskillsets.dev", token: "tok" }, tmp.env);
    const fetcher = stubFetcher({
      "/search": {
        commit: "abc123",
        results: [],
        truncated: false,
        highlight: "match",
      },
    });

    const result = await searchUnits({ query: "test" }, tmp.env, fetcher);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.highlight).toBe("match");
    }
  });

  test("commit and highlight are undefined when server omits them", async () => {
    await saveCredentials({ registrar: "https://noriskillsets.dev", token: "tok" }, tmp.env);
    const fetcher = stubFetcher({
      "/search": { results: [], truncated: false },
    });

    const result = await searchUnits({ query: "test" }, tmp.env, fetcher);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.commit).toBeUndefined();
      expect(result.highlight).toBeUndefined();
    }
  });
});

// ---------------------------------------------------------------------------
// publishToRegistrar — POST /publish
// ---------------------------------------------------------------------------

describe("publishToRegistrar", () => {
  let tmp: TmpHome;

  beforeEach(async () => {
    tmp = await makeTmpHome();
  });

  afterEach(async () => {
    await tmp.cleanup();
  });

  test("fails with NOT_LOGGED_IN when no credentials are stored", async () => {
    const result = await publishToRegistrar({ unit: "skillsets/my-skillset" }, tmp.env);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("NOT_LOGGED_IN");
    }
  });

  test("sends POST to /publish and returns success", async () => {
    await saveCredentials({ registrar: "https://noriskillsets.dev", token: "tok" }, tmp.env);
    const fetcher: Fetcher = async () =>
      new Response(
        JSON.stringify({
          unit: "skillsets/foo",
          version: "1.2.0",
          tag: "skillsets/foo@1.2.0",
          commit: "abc123",
          created: true,
        }),
        { status: 201 },
      );

    const result = await publishToRegistrar({ unit: "skillsets/foo" }, tmp.env, fetcher);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.version).toBe("1.2.0");
      expect(result.tag).toBe("skillsets/foo@1.2.0");
      expect(result.commit).toBe("abc123");
      expect(result.created).toBe(true);
    }
  });

  test("sends correct request body", async () => {
    await saveCredentials({ registrar: "https://noriskillsets.dev", token: "tok" }, tmp.env);
    let capturedBody: unknown;
    const fetcher: Fetcher = async (_url, init) => {
      capturedBody = JSON.parse(init?.body as string);
      return new Response(
        JSON.stringify({
          unit: "skillsets/foo",
          version: "1.0.0",
          tag: "t",
          commit: "c",
          created: true,
        }),
        { status: 201 },
      );
    };

    await publishToRegistrar({ unit: "skillsets/foo" }, tmp.env, fetcher);
    expect(capturedBody).toEqual({ unit: "skillsets/foo" });
  });

  test("sends Authorization header", async () => {
    await saveCredentials({ registrar: "https://noriskillsets.dev", token: "my-token" }, tmp.env);
    let capturedHeaders: Headers | undefined;
    const fetcher: Fetcher = async (_url, init) => {
      capturedHeaders = new Headers(init?.headers);
      return new Response(
        JSON.stringify({ unit: "u", version: "1.0.0", tag: "t", commit: "c", created: true }),
        { status: 201 },
      );
    };

    await publishToRegistrar({ unit: "skillsets/foo" }, tmp.env, fetcher);
    expect(capturedHeaders?.get("authorization")).toBe("Bearer my-token");
  });

  test("returns NETWORK_ERROR when fetch throws", async () => {
    await saveCredentials({ registrar: "https://noriskillsets.dev", token: "tok" }, tmp.env);
    const fetcher: Fetcher = async () => {
      throw new Error("dns failed");
    };

    const result = await publishToRegistrar({ unit: "skillsets/foo" }, tmp.env, fetcher);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("NETWORK_ERROR");
    }
  });

  test("returns PUBLISH_ERROR on non-2xx response", async () => {
    await saveCredentials({ registrar: "https://noriskillsets.dev", token: "tok" }, tmp.env);
    const fetcher: Fetcher = async () =>
      new Response(JSON.stringify({ error: { code: "conflict", message: "already published" } }), {
        status: 409,
      });

    const result = await publishToRegistrar({ unit: "skillsets/foo" }, tmp.env, fetcher);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("PUBLISH_ERROR");
      expect(result.message).toContain("already published");
    }
  });

  test("calls /publish endpoint", async () => {
    await saveCredentials({ registrar: "https://noriskillsets.dev", token: "tok" }, tmp.env);
    let capturedUrl = "";
    let capturedMethod = "";
    const fetcher: Fetcher = async (url, init) => {
      capturedUrl = url;
      capturedMethod = init?.method ?? "GET";
      return new Response(
        JSON.stringify({ unit: "u", version: "1.0.0", tag: "t", commit: "c", created: true }),
        { status: 201 },
      );
    };

    await publishToRegistrar({ unit: "skillsets/foo" }, tmp.env, fetcher);
    expect(capturedUrl).toContain("/publish");
    expect(capturedMethod).toBe("POST");
  });
});

// ---------------------------------------------------------------------------
// submitToRegistrar — POST /submit
// ---------------------------------------------------------------------------

describe("submitToRegistrar", () => {
  let tmp: TmpHome;

  beforeEach(async () => {
    tmp = await makeTmpHome();
  });

  afterEach(async () => {
    await tmp.cleanup();
  });

  test("fails with NOT_LOGGED_IN when no credentials are stored", async () => {
    const result = await submitToRegistrar({ unit: "skillsets/my-skillset", files: {} }, tmp.env);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("NOT_LOGGED_IN");
    }
  });

  test("sends POST to /submit and returns success with PR info", async () => {
    await saveCredentials({ registrar: "https://noriskillsets.dev", token: "tok" }, tmp.env);
    const fetcher: Fetcher = async () =>
      new Response(
        JSON.stringify({
          unit: "skillsets/foo",
          branch: "nori/foo",
          commit: "def456",
          created: true,
          pullRequest: { number: 42, url: "https://github.com/org/repo/pull/42" },
        }),
        { status: 201 },
      );

    const result = await submitToRegistrar(
      { unit: "skillsets/foo", files: { "nori.json": "{}" } },
      tmp.env,
      fetcher,
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.branch).toBe("nori/foo");
      expect(result.pullRequest.number).toBe(42);
      expect(result.pullRequest.url).toContain("pull/42");
    }
  });

  test("sends correct request body with unit and files", async () => {
    await saveCredentials({ registrar: "https://noriskillsets.dev", token: "tok" }, tmp.env);
    let capturedBody: unknown;
    const fetcher: Fetcher = async (_url, init) => {
      capturedBody = JSON.parse(init?.body as string);
      return new Response(
        JSON.stringify({
          unit: "u",
          branch: "b",
          commit: "c",
          created: true,
          pullRequest: { number: 1, url: "u" },
        }),
        { status: 201 },
      );
    };

    const files = { "nori.json": '{"name":"foo"}', "AGENTS.md": "# Agents" };
    await submitToRegistrar({ unit: "skillsets/foo", files }, tmp.env, fetcher);
    expect(capturedBody).toEqual({ unit: "skillsets/foo", files });
  });

  test("returns NETWORK_ERROR when fetch throws", async () => {
    await saveCredentials({ registrar: "https://noriskillsets.dev", token: "tok" }, tmp.env);
    const fetcher: Fetcher = async () => {
      throw new Error("connection refused");
    };

    const result = await submitToRegistrar({ unit: "skillsets/foo", files: {} }, tmp.env, fetcher);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("NETWORK_ERROR");
    }
  });

  test("returns SUBMIT_ERROR on non-2xx response", async () => {
    await saveCredentials({ registrar: "https://noriskillsets.dev", token: "tok" }, tmp.env);
    const fetcher: Fetcher = async () =>
      new Response(JSON.stringify({ error: { code: "validation", message: "invalid manifest" } }), {
        status: 422,
      });

    const result = await submitToRegistrar({ unit: "skillsets/foo", files: {} }, tmp.env, fetcher);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("SUBMIT_ERROR");
      expect(result.message).toContain("invalid manifest");
    }
  });

  test("calls /submit endpoint with POST method", async () => {
    await saveCredentials({ registrar: "https://noriskillsets.dev", token: "tok" }, tmp.env);
    let capturedUrl = "";
    let capturedMethod = "";
    const fetcher: Fetcher = async (url, init) => {
      capturedUrl = url;
      capturedMethod = init?.method ?? "GET";
      return new Response(
        JSON.stringify({
          unit: "u",
          branch: "b",
          commit: "c",
          created: true,
          pullRequest: { number: 1, url: "u" },
        }),
        { status: 201 },
      );
    };

    await submitToRegistrar({ unit: "skillsets/foo", files: {} }, tmp.env, fetcher);
    expect(capturedUrl).toContain("/submit");
    expect(capturedMethod).toBe("POST");
  });
});

// ---------------------------------------------------------------------------
// fetchArchive — GET /units/<type>/<name>/archive?version=X
// ---------------------------------------------------------------------------

describe("fetchArchive", () => {
  let tmp: TmpHome;

  beforeEach(async () => {
    tmp = await makeTmpHome();
  });

  afterEach(async () => {
    await tmp.cleanup();
  });

  test("returns the buffer on a 200 response", async () => {
    await saveCredentials({ registrar: "https://noriskillsets.dev", token: "tok" }, tmp.env);
    const body = Buffer.from("tarball-content");
    const fetcher: Fetcher = async () => new Response(body, { status: 200 });

    const result = await fetchArchive("skillset", "my-skillset", "1.0.0", tmp.env, fetcher);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(Buffer.from(result.buffer).toString()).toBe("tarball-content");
    }
  });

  test("calls /units/<type>/<name>/archive with version query param", async () => {
    await saveCredentials({ registrar: "https://noriskillsets.dev", token: "tok" }, tmp.env);
    let capturedUrl = "";
    const fetcher: Fetcher = async (url) => {
      capturedUrl = url;
      return new Response(Buffer.from("x"), { status: 200 });
    };

    await fetchArchive("skill", "my-skill", "2.0.0", tmp.env, fetcher);
    expect(capturedUrl).toContain("/units/skill/my-skill/archive");
    expect(capturedUrl).toContain("version=2.0.0");
  });

  test("returns HTTP_ERROR on non-200 response", async () => {
    await saveCredentials({ registrar: "https://noriskillsets.dev", token: "tok" }, tmp.env);
    const fetcher: Fetcher = async () => new Response("gone", { status: 410 });

    const result = await fetchArchive("skillset", "my-skillset", "1.0.0", tmp.env, fetcher);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("HTTP_ERROR");
    }
  });

  test("returns NETWORK_ERROR when fetch throws", async () => {
    await saveCredentials({ registrar: "https://noriskillsets.dev", token: "tok" }, tmp.env);
    const fetcher: Fetcher = async () => {
      throw new Error("dns failed");
    };

    const result = await fetchArchive("skillset", "my-skillset", "1.0.0", tmp.env, fetcher);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("NETWORK_ERROR");
    }
  });

  test("sends Authorization header when credentials present", async () => {
    await saveCredentials({ registrar: "https://noriskillsets.dev", token: "my-token" }, tmp.env);
    let capturedHeaders: Headers | undefined;
    const fetcher: Fetcher = async (_url, init) => {
      capturedHeaders = new Headers(init?.headers);
      return new Response(Buffer.from("content"), { status: 200 });
    };

    await fetchArchive("skillset", "my-skillset", "1.0.0", tmp.env, fetcher);
    expect(capturedHeaders?.get("authorization")).toBe("Bearer my-token");
  });

  test("fails with NOT_LOGGED_IN when no credentials are stored", async () => {
    const result = await fetchArchive("skillset", "my-skillset", "1.0.0", tmp.env);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("NOT_LOGGED_IN");
    }
  });
});

// ---------------------------------------------------------------------------
// fetchUnitDeps — GET /units/<type>/<name>/deps
// ---------------------------------------------------------------------------

describe("fetchUnitDeps", () => {
  let tmp: TmpHome;

  beforeEach(async () => {
    tmp = await makeTmpHome();
  });

  afterEach(async () => {
    await tmp.cleanup();
  });

  test("fails with NOT_LOGGED_IN when no credentials are stored", async () => {
    const result = await fetchUnitDeps("skillset", "my-skillset", tmp.env);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("NOT_LOGGED_IN");
    }
  });

  test("returns dependency list on success", async () => {
    await saveCredentials({ registrar: "https://noriskillsets.dev", token: "tok" }, tmp.env);
    const fetcher = stubFetcher({
      "/units/skillset/my-skillset/deps": {
        unit: "skillsets/my-skillset",
        commit: "abc123",
        dependencies: [
          {
            path: "skills/bar",
            type: "skill",
            name: "bar",
            relation: "direct",
            floor: "1.0.0",
            version: "1.0.0",
            sha: "def",
            state: "published",
          },
        ],
      },
    });

    const result = await fetchUnitDeps("skillset", "my-skillset", tmp.env, fetcher);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.dependencies).toHaveLength(1);
      expect(result.dependencies[0]).toMatchObject({ name: "bar", relation: "direct" });
    }
  });

  test("returns NOT_FOUND on 404 response", async () => {
    await saveCredentials({ registrar: "https://noriskillsets.dev", token: "tok" }, tmp.env);
    const fetcher = stubFetcher({});

    const result = await fetchUnitDeps("skillset", "no-such", tmp.env, fetcher);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("NOT_FOUND");
    }
  });

  test("returns NETWORK_ERROR when fetch throws", async () => {
    await saveCredentials({ registrar: "https://noriskillsets.dev", token: "tok" }, tmp.env);
    const fetcher: Fetcher = async () => {
      throw new Error("connection refused");
    };

    const result = await fetchUnitDeps("skillset", "my-skillset", tmp.env, fetcher);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("NETWORK_ERROR");
    }
  });

  test("calls /units/<type>/<name>/deps endpoint", async () => {
    await saveCredentials({ registrar: "https://noriskillsets.dev", token: "tok" }, tmp.env);
    let capturedUrl = "";
    const fetcher: Fetcher = async (url) => {
      capturedUrl = url;
      return new Response(JSON.stringify({ unit: "u", commit: "c", dependencies: [] }), {
        status: 200,
      });
    };

    await fetchUnitDeps("skillset", "my-skillset", tmp.env, fetcher);
    expect(capturedUrl).toContain("/units/skillset/my-skillset/deps");
  });

  test("sends Authorization header", async () => {
    await saveCredentials({ registrar: "https://noriskillsets.dev", token: "my-secret" }, tmp.env);
    let capturedHeaders: Headers | undefined;
    const fetcher: Fetcher = async (_url, init) => {
      capturedHeaders = new Headers(init?.headers);
      return new Response(JSON.stringify({ unit: "u", commit: "c", dependencies: [] }), {
        status: 200,
      });
    };

    await fetchUnitDeps("skillset", "my-skillset", tmp.env, fetcher);
    expect(capturedHeaders?.get("authorization")).toBe("Bearer my-secret");
  });
});

// ---------------------------------------------------------------------------
// fetchTarball (unchanged)
// ---------------------------------------------------------------------------

describe("fetchTarball", () => {
  test("returns the buffer on a 200 response", async () => {
    const body = Buffer.from("tarball-content");
    const fetcher: Fetcher = async () => new Response(body, { status: 200 });

    const result = await fetchTarball(
      "https://noriskillsets.dev/tarball/my-skillset/1.0.0",
      "tok",
      fetcher,
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(Buffer.from(result.buffer).toString()).toBe("tarball-content");
    }
  });

  test("returns HTTP_ERROR on non-200 response", async () => {
    const fetcher: Fetcher = async () => new Response("gone", { status: 410 });

    const result = await fetchTarball(
      "https://noriskillsets.dev/tarball/my-skillset/1.0.0",
      "tok",
      fetcher,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("HTTP_ERROR");
    }
  });

  test("returns NETWORK_ERROR when fetch throws", async () => {
    const fetcher: Fetcher = async () => {
      throw new Error("dns failed");
    };

    const result = await fetchTarball(
      "https://noriskillsets.dev/tarball/my-skillset/1.0.0",
      "tok",
      fetcher,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("NETWORK_ERROR");
    }
  });

  test("sends Authorization header when token is provided", async () => {
    let capturedHeaders: Headers | undefined;
    const fetcher: Fetcher = async (_url, init) => {
      capturedHeaders = new Headers(init?.headers);
      return new Response(Buffer.from("content"), { status: 200 });
    };

    await fetchTarball("https://noriskillsets.dev/tarball/my-skillset/1.0.0", "my-token", fetcher);
    expect(capturedHeaders?.get("authorization")).toBe("Bearer my-token");
  });

  test("omits Authorization header when token is undefined", async () => {
    let capturedHeaders: Headers | undefined;
    const fetcher: Fetcher = async (_url, init) => {
      capturedHeaders = new Headers(init?.headers);
      return new Response(Buffer.from("content"), { status: 200 });
    };

    await fetchTarball("https://noriskillsets.dev/tarball/my-skillset/1.0.0", undefined, fetcher);
    expect(capturedHeaders?.has("authorization")).toBe(false);
  });
});
