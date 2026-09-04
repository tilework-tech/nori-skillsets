import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { submitUnit, type SubmitResult } from "./submit.js";
import { saveCredentials } from "../core/credentials.js";
import type { Fetcher } from "../core/registrar.js";
import { writeSkillset } from "../testing/skillsets.js";
import { makeTmpHome, type TmpHome } from "../testing/tmpHome.js";

let tmp: TmpHome;

beforeEach(async () => {
  tmp = await makeTmpHome();
});

afterEach(async () => {
  await tmp.cleanup();
});

const succeeded = (result: SubmitResult) => {
  if (!result.ok) {
    throw new Error(`expected success, got ${result.code}: ${result.message}`);
  }
  return result;
};

const refused = (result: SubmitResult) => {
  if (result.ok) {
    throw new Error(`expected failure, but submitted ${result.name} on ${result.branch}`);
  }
  return result;
};

const seedCredentials = async (): Promise<void> => {
  await saveCredentials({ registrar: "https://noriskillsets.dev", token: "tok" }, tmp.env);
};

const makeSubmitFetcher = (
  response: object = {
    unit: "skillsets/my-skillset",
    branch: "nori/my-skillset",
    commit: "abc123",
    created: true,
    pullRequest: { number: 42, url: "https://github.com/org/repo/pull/42" },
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
        JSON.stringify({ error: { code: "SUBMIT_ERROR", message: "submit failed" } }),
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

describe("submit success", () => {
  test("returns name, branch, and pullRequest on success", async () => {
    await seedCredentials();
    await writeSkillset(tmp, "my-skillset", { instructions: "hello\n" });
    const { fetcher } = makeSubmitFetcher();

    const result = succeeded(await submitUnit({ name: "my-skillset" }, tmp.env, fetcher));

    expect(result.name).toBe("my-skillset");
    expect(result.branch).toBe("nori/my-skillset");
    expect(result.pullRequest).toEqual({
      number: 42,
      url: "https://github.com/org/repo/pull/42",
    });
  });

  test("sends POST /api/submit with unit and files", async () => {
    await seedCredentials();
    await writeSkillset(tmp, "my-skillset", { instructions: "hello\n" });
    const { fetcher, requests } = makeSubmitFetcher();

    succeeded(await submitUnit({ name: "my-skillset" }, tmp.env, fetcher));

    expect(requests).toHaveLength(1);
    expect(requests[0]!.url).toContain("/api/submit");
    expect(requests[0]!.method).toBe("POST");
    const body = requests[0]!.body as { unit: string; files: Record<string, string> };
    expect(body.unit).toBe("skillsets/my-skillset");
    expect(body.files["nori.json"]).toBeDefined();
  });

  test("includes AGENTS.md in submitted files", async () => {
    await seedCredentials();
    await writeSkillset(tmp, "my-skillset", { instructions: "my instructions\n" });
    const { fetcher, requests } = makeSubmitFetcher();

    succeeded(await submitUnit({ name: "my-skillset" }, tmp.env, fetcher));

    const body = requests[0]!.body as { files: Record<string, string> };
    expect(body.files["AGENTS.md"]).toBe("my instructions\n");
  });

  test("includes inlined-skills in submitted files", async () => {
    await seedCredentials();
    await writeSkillset(tmp, "my-skillset", {
      instructions: "hello\n",
      inlinedSkills: { alpha: { "SKILL.md": "skill body\n" } },
    });
    const { fetcher, requests } = makeSubmitFetcher();

    succeeded(await submitUnit({ name: "my-skillset" }, tmp.env, fetcher));

    const body = requests[0]!.body as { files: Record<string, string> };
    expect(body.files["inlined-skills/alpha/SKILL.md"]).toBe("skill body\n");
  });

  test("includes commands in submitted files", async () => {
    await seedCredentials();
    await writeSkillset(tmp, "my-skillset", {
      instructions: "hello\n",
      commands: { review: "review body\n" },
    });
    const { fetcher, requests } = makeSubmitFetcher();

    succeeded(await submitUnit({ name: "my-skillset" }, tmp.env, fetcher));

    const body = requests[0]!.body as { files: Record<string, string> };
    expect(body.files["commands/review.md"]).toBe("review body\n");
  });

  test("drops materialized skills/ directory from submitted files", async () => {
    await seedCredentials();
    await writeSkillset(tmp, "my-skillset", {
      instructions: "hello\n",
      skills: { dep: { version: "1.0.0", files: { "SKILL.md": "dep skill\n" } } },
    });
    const { fetcher, requests } = makeSubmitFetcher();

    succeeded(await submitUnit({ name: "my-skillset" }, tmp.env, fetcher));

    const body = requests[0]!.body as { files: Record<string, string> };
    const skillsPaths = Object.keys(body.files).filter((p) => p.startsWith("skills/"));
    expect(skillsPaths).toEqual([]);
  });

  test("drops materialized subagents/ directory from submitted files", async () => {
    await seedCredentials();
    await writeSkillset(tmp, "my-skillset", {
      instructions: "hello\n",
      subagents: { dep: { version: "0.1.0", body: "dep subagent\n" } },
    });
    const { fetcher, requests } = makeSubmitFetcher();

    succeeded(await submitUnit({ name: "my-skillset" }, tmp.env, fetcher));

    const body = requests[0]!.body as { files: Record<string, string> };
    const subagentPaths = Object.keys(body.files).filter((p) => p.startsWith("subagents/"));
    expect(subagentPaths).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Failure modes
// ---------------------------------------------------------------------------

describe("submit failures", () => {
  test("returns INVALID_NAME for an invalid unit name", async () => {
    await seedCredentials();

    const result = refused(await submitUnit({ name: "INVALID" }, tmp.env));

    expect(result.code).toBe("INVALID_NAME");
    expect(result.usage).toBe(true);
  });

  test("returns SKILLSET_NOT_FOUND when the skillset is not in the cache", async () => {
    await seedCredentials();

    const result = refused(await submitUnit({ name: "no-such-skillset" }, tmp.env));

    expect(result.code).toBe("SKILLSET_NOT_FOUND");
  });

  test("returns SKILLSET_INVALID when the manifest is broken", async () => {
    await seedCredentials();
    await writeSkillset(tmp, "bad-manifest", { rawManifest: "not json" });

    const result = refused(await submitUnit({ name: "bad-manifest" }, tmp.env));

    expect(result.code).toBe("SKILLSET_INVALID");
  });

  test("returns NOT_LOGGED_IN when no credentials exist", async () => {
    await writeSkillset(tmp, "my-skillset", { instructions: "hello\n" });
    const { fetcher } = makeSubmitFetcher();

    const result = refused(await submitUnit({ name: "my-skillset" }, tmp.env, fetcher));

    expect(result.code).toBe("NOT_LOGGED_IN");
  });

  test("returns SUBMIT_ERROR when server returns error", async () => {
    await seedCredentials();
    await writeSkillset(tmp, "my-skillset", { instructions: "hello\n" });
    const { fetcher } = makeSubmitFetcher({}, 422);

    const result = refused(await submitUnit({ name: "my-skillset" }, tmp.env, fetcher));

    expect(result.code).toBe("SUBMIT_ERROR");
  });
});
