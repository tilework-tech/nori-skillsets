import { afterEach, beforeEach, describe, expect, test } from "vitest";

import {
  parseDownloadSpec,
  resolveUnit,
  fetchTarball,
  type Fetcher,
  type Packument,
} from "./registrar.js";
import { saveCredentials } from "./credentials.js";
import { makeTmpHome, type TmpHome } from "../testing/tmpHome.js";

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
// resolveUnit
// ---------------------------------------------------------------------------

describe("resolveUnit", () => {
  let tmp: TmpHome;

  beforeEach(async () => {
    tmp = await makeTmpHome();
  });

  afterEach(async () => {
    await tmp.cleanup();
  });

  const packument = (
    name: string,
    type: "skillset" | "skill" | "subagent",
    versions: Record<string, { tarball?: string; shasum?: string }>,
    latest?: string,
  ): Packument => ({
    name,
    type,
    versions: Object.fromEntries(
      Object.entries(versions).map(([v, dist]) => [v, { version: v, dist }]),
    ),
    "dist-tags": { latest: latest ?? Object.keys(versions).pop()! },
  });

  const stubFetcher = (responses: Record<string, Packument | number>): Fetcher => {
    return async (url: string) => {
      const match = Object.entries(responses).find(([pattern]) => url.includes(pattern));
      if (!match) {
        return new Response(JSON.stringify({ error: "not found" }), { status: 404 });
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

  test("fails with NOT_LOGGED_IN when no credentials are stored", async () => {
    const result = await resolveUnit({ name: "my-skillset", version: undefined }, tmp.env);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("NOT_LOGGED_IN");
    }
  });

  test("resolves a skillset from the skillsets endpoint", async () => {
    await saveCredentials({ registrar: "https://noriskillsets.dev", token: "tok" }, tmp.env);
    const pack = packument("my-skillset", "skillset", {
      "1.0.0": {
        tarball: "https://noriskillsets.dev/tarball/my-skillset/1.0.0",
        shasum: "abc123",
      },
    });
    const fetcher = stubFetcher({ "/api/skillsets/my-skillset": pack });

    const result = await resolveUnit({ name: "my-skillset", version: undefined }, tmp.env, fetcher);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.name).toBe("my-skillset");
      expect(result.type).toBe("skillset");
      expect(result.version).toBe("1.0.0");
      expect(result.tarballUrl).toContain("my-skillset");
      expect(result.shasum).toBe("abc123");
    }
  });

  test("tries skills endpoint when skillsets returns 404", async () => {
    await saveCredentials({ registrar: "https://noriskillsets.dev", token: "tok" }, tmp.env);
    const pack = packument("my-skill", "skill", {
      "2.0.0": {
        tarball: "https://noriskillsets.dev/tarball/my-skill/2.0.0",
        shasum: "def456",
      },
    });
    const fetcher = stubFetcher({
      "/api/skillsets/my-skill": 404,
      "/api/skills/my-skill": pack,
    });

    const result = await resolveUnit({ name: "my-skill", version: undefined }, tmp.env, fetcher);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.type).toBe("skill");
    }
  });

  test("tries subagents endpoint when skillsets and skills return 404", async () => {
    await saveCredentials({ registrar: "https://noriskillsets.dev", token: "tok" }, tmp.env);
    const pack = packument("my-agent", "subagent", {
      "1.0.0": {
        tarball: "https://noriskillsets.dev/tarball/my-agent/1.0.0",
      },
    });
    const fetcher = stubFetcher({
      "/api/skillsets/my-agent": 404,
      "/api/skills/my-agent": 404,
      "/api/subagents/my-agent": pack,
    });

    const result = await resolveUnit({ name: "my-agent", version: undefined }, tmp.env, fetcher);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.type).toBe("subagent");
    }
  });

  test("returns NOT_FOUND when all endpoints return 404", async () => {
    await saveCredentials({ registrar: "https://noriskillsets.dev", token: "tok" }, tmp.env);
    const fetcher = stubFetcher({
      "/api/skillsets/no-such": 404,
      "/api/skills/no-such": 404,
      "/api/subagents/no-such": 404,
    });

    const result = await resolveUnit({ name: "no-such", version: undefined }, tmp.env, fetcher);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("NOT_FOUND");
    }
  });

  test("resolves a specific version when requested", async () => {
    await saveCredentials({ registrar: "https://noriskillsets.dev", token: "tok" }, tmp.env);
    const pack = packument(
      "my-skillset",
      "skillset",
      {
        "1.0.0": {
          tarball: "https://noriskillsets.dev/tarball/my-skillset/1.0.0",
          shasum: "aaa",
        },
        "2.0.0": {
          tarball: "https://noriskillsets.dev/tarball/my-skillset/2.0.0",
          shasum: "bbb",
        },
      },
      "2.0.0",
    );
    const fetcher = stubFetcher({ "/api/skillsets/my-skillset": pack });

    const result = await resolveUnit({ name: "my-skillset", version: "1.0.0" }, tmp.env, fetcher);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.version).toBe("1.0.0");
      expect(result.shasum).toBe("aaa");
    }
  });

  test("resolves latest when no version specified", async () => {
    await saveCredentials({ registrar: "https://noriskillsets.dev", token: "tok" }, tmp.env);
    const pack = packument(
      "my-skillset",
      "skillset",
      {
        "1.0.0": {
          tarball: "https://noriskillsets.dev/tarball/my-skillset/1.0.0",
          shasum: "aaa",
        },
        "2.0.0": {
          tarball: "https://noriskillsets.dev/tarball/my-skillset/2.0.0",
          shasum: "bbb",
        },
      },
      "2.0.0",
    );
    const fetcher = stubFetcher({ "/api/skillsets/my-skillset": pack });

    const result = await resolveUnit({ name: "my-skillset", version: undefined }, tmp.env, fetcher);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.version).toBe("2.0.0");
    }
  });

  test("returns VERSION_NOT_FOUND when the requested version does not exist", async () => {
    await saveCredentials({ registrar: "https://noriskillsets.dev", token: "tok" }, tmp.env);
    const pack = packument("my-skillset", "skillset", {
      "1.0.0": {
        tarball: "https://noriskillsets.dev/tarball/my-skillset/1.0.0",
      },
    });
    const fetcher = stubFetcher({ "/api/skillsets/my-skillset": pack });

    const result = await resolveUnit({ name: "my-skillset", version: "9.9.9" }, tmp.env, fetcher);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("VERSION_NOT_FOUND");
    }
  });

  test("sends Authorization header with the token", async () => {
    await saveCredentials({ registrar: "https://noriskillsets.dev", token: "my-secret" }, tmp.env);
    let capturedHeaders: Headers | undefined;
    const fetcher: Fetcher = async (url, init) => {
      capturedHeaders = new Headers(init?.headers);
      const pack = packument("my-skillset", "skillset", {
        "1.0.0": {
          tarball: "https://noriskillsets.dev/tarball/my-skillset/1.0.0",
        },
      });
      return new Response(JSON.stringify(pack), { status: 200 });
    };

    await resolveUnit({ name: "my-skillset", version: undefined }, tmp.env, fetcher);
    expect(capturedHeaders?.get("authorization")).toBe("Bearer my-secret");
  });

  test("uses registrar URL from credentials", async () => {
    await saveCredentials({ registrar: "https://custom.registry.dev", token: "tok" }, tmp.env);
    let capturedUrl = "";
    const fetcher: Fetcher = async (url) => {
      capturedUrl = url;
      return new Response(JSON.stringify({ error: "not found" }), { status: 404 });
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
      "/api/skillsets/my-skillset": 500,
      "/api/skills/my-skillset": 500,
      "/api/subagents/my-skillset": 500,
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

  test("returns NO_TARBALL when version exists but has no tarball URL", async () => {
    await saveCredentials({ registrar: "https://noriskillsets.dev", token: "tok" }, tmp.env);
    const pack: Packument = {
      name: "my-skillset",
      type: "skillset",
      versions: { "1.0.0": { version: "1.0.0" } },
      "dist-tags": { latest: "1.0.0" },
    };
    const fetcher = stubFetcher({ "/api/skillsets/my-skillset": pack });

    const result = await resolveUnit({ name: "my-skillset", version: undefined }, tmp.env, fetcher);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("NO_TARBALL");
    }
  });
});

// ---------------------------------------------------------------------------
// fetchTarball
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
