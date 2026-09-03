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
  results: Array<{
    path: string;
    type: string;
    name: string;
    state: string;
    versions: string[];
    description?: string;
  }> = [],
  truncated: boolean = false,
): Fetcher => {
  return async () => {
    return new Response(JSON.stringify({ results, truncated }), {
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
    const fetcher = stubSearchFetcher([
      {
        path: "skillsets/alpha",
        type: "skillset",
        name: "alpha",
        state: "published",
        versions: ["1.0.0"],
        description: "a skillset",
      },
    ]);

    const result = succeeded(await searchRegistrar({ query: "alpha" }, tmp.env, fetcher));
    expect(result.hits).toHaveLength(1);
    expect(result.hits[0]).toMatchObject({ name: "alpha", type: "skillset" });
    expect(result.query).toBe("alpha");
  });

  test("returns empty hits for a query with no matches", async () => {
    await seedCredentials();
    const fetcher = stubSearchFetcher([]);

    const result = succeeded(await searchRegistrar({ query: "nothing" }, tmp.env, fetcher));
    expect(result.hits).toEqual([]);
  });

  test("filters by type client-side", async () => {
    await seedCredentials();
    const fetcher = stubSearchFetcher([
      {
        path: "skillsets/alpha",
        type: "skillset",
        name: "alpha",
        state: "published",
        versions: ["1.0.0"],
      },
      {
        path: "skills/beta",
        type: "skill",
        name: "beta",
        state: "published",
        versions: ["1.0.0"],
      },
    ]);

    const result = succeeded(
      await searchRegistrar({ query: "test", type: "skill" }, tmp.env, fetcher),
    );
    expect(result.hits).toHaveLength(1);
    expect(result.hits[0]!.name).toBe("beta");
  });

  test("applies limit client-side", async () => {
    await seedCredentials();
    const fetcher = stubSearchFetcher([
      {
        path: "skillsets/a",
        type: "skillset",
        name: "a",
        state: "published",
        versions: ["1.0.0"],
      },
      {
        path: "skillsets/b",
        type: "skillset",
        name: "b",
        state: "published",
        versions: ["1.0.0"],
      },
      {
        path: "skillsets/c",
        type: "skillset",
        name: "c",
        state: "published",
        versions: ["1.0.0"],
      },
    ]);

    const result = succeeded(await searchRegistrar({ query: "test", limit: 2 }, tmp.env, fetcher));
    expect(result.hits).toHaveLength(2);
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
    const fetcher = stubSearchFetcher([]);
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
