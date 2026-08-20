import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { searchRegistrar, type SearchCommandResult } from "./search.js";
import type { Fetcher } from "../core/registrar.js";
import { saveCredentials } from "../core/credentials.js";
import { makeTmpHome, type TmpHome } from "../testing/tmpHome.js";

let tmp: TmpHome;

beforeEach(async () => {
  tmp = await makeTmpHome();
});

afterEach(async () => {
  await tmp.cleanup();
});

const succeeded = (result: SearchCommandResult) => {
  if (!result.ok) {
    throw new Error(`expected success, got ${result.code}: ${result.message}`);
  }
  return result;
};

const refused = (result: SearchCommandResult) => {
  if (result.ok) {
    throw new Error(`expected failure, but got ${result.hits.length} hits`);
  }
  return result;
};

const seedCredentials = async (): Promise<void> => {
  await saveCredentials({ registrar: "https://noriskillsets.dev", token: "tok" }, tmp.env);
};

const stubSearchFetcher = (
  responses: Record<string, Array<{ name: string; description: string }> | number>,
): Fetcher => {
  return async (url: string) => {
    const match = Object.entries(responses).find(([pattern]) => url.includes(pattern));
    if (!match) {
      return new Response(JSON.stringify([]), { status: 200 });
    }
    const [, value] = match;
    if (typeof value === "number") {
      return new Response(JSON.stringify({ error: "error" }), { status: value });
    }
    return new Response(JSON.stringify(value), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
};

// ---------------------------------------------------------------------------
// Success
// ---------------------------------------------------------------------------

describe("search success", () => {
  test("returns results for a valid query", async () => {
    await seedCredentials();
    const fetcher = stubSearchFetcher({
      "/api/skillsets/search": [{ name: "alpha", description: "a skillset" }],
      "/api/skills/search": [],
      "/api/subagents/search": [],
    });

    const result = succeeded(await searchRegistrar({ query: "alpha" }, tmp.env, fetcher));
    expect(result.hits).toHaveLength(1);
    expect(result.hits[0]).toMatchObject({ name: "alpha", type: "skillset" });
    expect(result.query).toBe("alpha");
  });

  test("returns empty hits for a query with no matches", async () => {
    await seedCredentials();
    const fetcher = stubSearchFetcher({
      "/api/skillsets/search": [],
      "/api/skills/search": [],
      "/api/subagents/search": [],
    });

    const result = succeeded(await searchRegistrar({ query: "nothing" }, tmp.env, fetcher));
    expect(result.hits).toEqual([]);
  });

  test("passes type filter through to the search", async () => {
    await seedCredentials();
    const calledUrls: string[] = [];
    const fetcher: Fetcher = async (url) => {
      calledUrls.push(url);
      return new Response(JSON.stringify([]), { status: 200 });
    };

    await searchRegistrar({ query: "test", type: "skill" }, tmp.env, fetcher);
    expect(calledUrls.some((u) => u.includes("/api/skills/search"))).toBe(true);
    expect(calledUrls.some((u) => u.includes("/api/skillsets/search"))).toBe(false);
  });

  test("passes limit through to the search", async () => {
    await seedCredentials();
    let capturedUrl = "";
    const fetcher: Fetcher = async (url) => {
      capturedUrl = url;
      return new Response(JSON.stringify([]), { status: 200 });
    };

    await searchRegistrar({ query: "test", limit: 10 }, tmp.env, fetcher);
    expect(capturedUrl).toContain("limit=10");
  });
});

// ---------------------------------------------------------------------------
// Input validation
// ---------------------------------------------------------------------------

describe("search input validation", () => {
  test("returns EMPTY_QUERY for an empty query string", async () => {
    await seedCredentials();
    const result = refused(await searchRegistrar({ query: "" }, tmp.env));
    expect(result.code).toBe("EMPTY_QUERY");
    expect(result.usage).toBe(true);
  });

  test("returns EMPTY_QUERY for a whitespace-only query", async () => {
    await seedCredentials();
    const result = refused(await searchRegistrar({ query: "   " }, tmp.env));
    expect(result.code).toBe("EMPTY_QUERY");
    expect(result.usage).toBe(true);
  });

  test("returns INVALID_TYPE for an unrecognized type", async () => {
    await seedCredentials();
    const result = refused(await searchRegistrar({ query: "test", type: "widget" }, tmp.env));
    expect(result.code).toBe("INVALID_TYPE");
    expect(result.usage).toBe(true);
  });

  test("includes suggestions for a near-miss type", async () => {
    await seedCredentials();
    const result = refused(await searchRegistrar({ query: "test", type: "skilset" }, tmp.env));
    expect(result.code).toBe("INVALID_TYPE");
    expect(result.suggestions).toContain("skillset");
  });

  test("returns INVALID_LIMIT for NaN limit", async () => {
    await seedCredentials();
    const result = refused(await searchRegistrar({ query: "test", limit: NaN }, tmp.env));
    expect(result.code).toBe("INVALID_LIMIT");
    expect(result.usage).toBe(true);
  });

  test("returns INVALID_LIMIT for a negative limit", async () => {
    await seedCredentials();
    const result = refused(await searchRegistrar({ query: "test", limit: -1 }, tmp.env));
    expect(result.code).toBe("INVALID_LIMIT");
    expect(result.usage).toBe(true);
  });

  test("returns INVALID_LIMIT for a fractional limit", async () => {
    await seedCredentials();
    const result = refused(await searchRegistrar({ query: "test", limit: 3.5 }, tmp.env));
    expect(result.code).toBe("INVALID_LIMIT");
    expect(result.usage).toBe(true);
  });

  test("accepts each valid unit type", async () => {
    await seedCredentials();
    const fetcher = stubSearchFetcher({});
    for (const type of ["skillset", "skill", "subagent"] as const) {
      const result = await searchRegistrar({ query: "test", type }, tmp.env, fetcher);
      expect(result.ok).toBe(true);
    }
  });
});

// ---------------------------------------------------------------------------
// Failure modes
// ---------------------------------------------------------------------------

describe("search failures", () => {
  test("returns NOT_LOGGED_IN when no credentials exist", async () => {
    const result = refused(await searchRegistrar({ query: "test" }, tmp.env));
    expect(result.code).toBe("NOT_LOGGED_IN");
    expect(result.usage).toBe(false);
  });

  test("returns NETWORK_ERROR when fetch fails", async () => {
    await seedCredentials();
    const fetcher: Fetcher = async () => {
      throw new Error("network down");
    };

    const result = refused(await searchRegistrar({ query: "test" }, tmp.env, fetcher));
    expect(result.code).toBe("NETWORK_ERROR");
    expect(result.usage).toBe(false);
  });
});
