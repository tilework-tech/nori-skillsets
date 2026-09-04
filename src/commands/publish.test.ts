import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { publishUnit, type PublishResult } from "./publish.js";
import { saveCredentials } from "../core/credentials.js";
import type { Fetcher } from "../core/registrar.js";
import { makeTmpHome, type TmpHome } from "../testing/tmpHome.js";

let tmp: TmpHome;

beforeEach(async () => {
  tmp = await makeTmpHome();
});

afterEach(async () => {
  await tmp.cleanup();
});

const succeeded = (result: PublishResult) => {
  if (!result.ok) {
    throw new Error(`expected success, got ${result.code}: ${result.message}`);
  }
  return result;
};

const refused = (result: PublishResult) => {
  if (result.ok) {
    throw new Error(`expected failure, but published ${result.name}@${result.version}`);
  }
  return result;
};

const seedCredentials = async (): Promise<void> => {
  await saveCredentials({ registrar: "https://noriskillsets.dev", token: "tok" }, tmp.env);
};

const makePublishFetcher = (
  response: object = {
    unit: "skillsets/my-skillset",
    version: "1.2.0",
    tag: "skillsets/my-skillset@1.2.0",
    commit: "abc123",
    created: true,
  },
  status: number = 200,
): { fetcher: Fetcher; requests: Array<{ url: string; method: string; body: unknown }> } => {
  const requests: Array<{ url: string; method: string; body: unknown }> = [];
  const fetcher: Fetcher = async (url, init) => {
    let body: unknown;
    if (init?.body) {
      body = JSON.parse(init.body as string);
    }
    requests.push({ url, method: init?.method ?? "GET", body });

    if (status !== 200) {
      return new Response(
        JSON.stringify({ error: { code: "PUBLISH_ERROR", message: "publish failed" } }),
        { status },
      );
    }
    return new Response(JSON.stringify(response), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  return { fetcher, requests };
};

// ---------------------------------------------------------------------------
// Success
// ---------------------------------------------------------------------------

describe("publish success", () => {
  test("returns name, version, and tag on success", async () => {
    await seedCredentials();
    const { fetcher } = makePublishFetcher();

    const result = succeeded(await publishUnit({ name: "my-skillset" }, tmp.env, fetcher));

    expect(result.name).toBe("my-skillset");
    expect(result.version).toBe("1.2.0");
    expect(result.tag).toBe("skillsets/my-skillset@1.2.0");
  });

  test("sends POST /api/publish with correct body", async () => {
    await seedCredentials();
    const { fetcher, requests } = makePublishFetcher();

    succeeded(await publishUnit({ name: "my-skillset" }, tmp.env, fetcher));

    expect(requests).toHaveLength(1);
    expect(requests[0]!.url).toContain("/api/publish");
    expect(requests[0]!.method).toBe("POST");
    expect(requests[0]!.body).toEqual({ unit: "skillsets/my-skillset" });
  });
});

// ---------------------------------------------------------------------------
// Failures
// ---------------------------------------------------------------------------

describe("publish failures", () => {
  test("returns INVALID_NAME for an invalid unit name", async () => {
    await seedCredentials();
    const { fetcher } = makePublishFetcher();

    const result = refused(await publishUnit({ name: "INVALID" }, tmp.env, fetcher));

    expect(result.code).toBe("INVALID_NAME");
    expect(result.usage).toBe(true);
  });

  test("returns NOT_LOGGED_IN when no credentials exist", async () => {
    const { fetcher } = makePublishFetcher();

    const result = refused(await publishUnit({ name: "my-skillset" }, tmp.env, fetcher));

    expect(result.code).toBe("NOT_LOGGED_IN");
  });

  test("returns PUBLISH_ERROR when server returns error", async () => {
    await seedCredentials();
    const { fetcher } = makePublishFetcher({}, 422);

    const result = refused(await publishUnit({ name: "my-skillset" }, tmp.env, fetcher));

    expect(result.code).toBe("PUBLISH_ERROR");
  });

  test("returns PUBLISH_ERROR when server returns 500", async () => {
    await seedCredentials();
    const { fetcher } = makePublishFetcher({}, 500);

    const result = refused(await publishUnit({ name: "my-skillset" }, tmp.env, fetcher));

    expect(result.code).toBe("PUBLISH_ERROR");
  });
});
