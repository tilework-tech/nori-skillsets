import fs from "node:fs/promises";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { publishUnit, type PublishResult } from "./publish.js";
import { saveCredentials } from "../core/credentials.js";
import type { GitRunner } from "../core/git.js";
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

const seedCredentials = async (repo?: string): Promise<void> => {
  await saveCredentials(
    { registrar: "https://noriskillsets.dev", token: "tok", ...(repo ? { repo } : {}) },
    tmp.env,
  );
};

const snapshotTree = async (dir: string): Promise<Record<string, string>> => {
  const result: Record<string, string> = {};
  const entries = await fs.readdir(dir, { recursive: true, withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const file = path.join(entry.parentPath, entry.name);
    const relative = path.relative(dir, file).split(path.sep).join("/");
    result[relative] = await fs.readFile(file, "utf8");
  }
  return result;
};

const MANIFEST = {
  name: "my-skillset",
  version: "1.2.0",
  type: "skillset",
  dependencies: {
    skills: { "my-skill": "1.0.0" },
  },
};

const RESOLVED = {
  "skills/my-skill": { version: "1.4.0", sha: "abc123" },
  "skills/transitive": { version: "2.0.1", sha: "def456" },
};

/**
 * A runner that records calls and seeds a nori.json into the sparse-checkout directory
 * during the clone step. Snapshots the checkout tree at commit time so tests can inspect
 * what was staged.
 */
const makeSeedingRunner = (
  manifest: Record<string, unknown> = MANIFEST,
): {
  runner: GitRunner;
  calls: Array<{ args: string[]; cwd?: string; env?: NodeJS.ProcessEnv }>;
  snapshot: () => Record<string, string>;
} => {
  const calls: Array<{ args: string[]; cwd?: string; env?: NodeJS.ProcessEnv }> = [];
  let captured: Record<string, string> = {};
  const runner: GitRunner = async (args, options) => {
    calls.push({ args, cwd: options?.cwd, env: options?.env });
    if (args[0] === "clone") {
      const dest = args[args.length - 1]!;
      await fs.mkdir(dest, { recursive: true });
    }
    if (args[0] === "sparse-checkout" && options?.cwd) {
      const unitDir = path.join(options.cwd, `skillsets/${manifest.name}`);
      await fs.mkdir(unitDir, { recursive: true });
      await fs.writeFile(
        path.join(unitDir, "nori.json"),
        JSON.stringify(manifest, null, 2) + "\n",
        "utf8",
      );
    }
    if (args[0] === "add" && options?.cwd) {
      captured = await snapshotTree(options.cwd);
    }
    return { stdout: "", stderr: "" };
  };
  return { runner, calls, snapshot: () => captured };
};

/**
 * A fetcher that responds to POST /resolve and POST /publish/tag with canned responses.
 * Records all requests for inspection.
 */
const makeMockFetcher = (
  resolveResponse: { resolved: Record<string, { version: string; sha: string }> } = {
    resolved: RESOLVED,
  },
  tagStatus: number = 200,
): {
  fetcher: Fetcher;
  requests: Array<{ url: string; method: string; body: unknown; headers: Record<string, string> }>;
} => {
  const requests: Array<{
    url: string;
    method: string;
    body: unknown;
    headers: Record<string, string>;
  }> = [];
  const fetcher: Fetcher = async (url, init) => {
    const headers: Record<string, string> = {};
    if (init?.headers) {
      for (const [k, v] of Object.entries(init.headers as Record<string, string>)) {
        headers[k] = v;
      }
    }
    let body: unknown;
    if (init?.body) {
      body = JSON.parse(init.body as string);
    }
    requests.push({ url, method: init?.method ?? "GET", body, headers });

    if (url.includes("/api/resolve")) {
      return new Response(JSON.stringify(resolveResponse), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (url.includes("/api/publish/tag")) {
      if (tagStatus !== 200) {
        return new Response(JSON.stringify({ error: "tag already exists" }), {
          status: tagStatus,
        });
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response(JSON.stringify({ error: "not found" }), { status: 404 });
  };
  return { fetcher, requests };
};

const failing = (message: string): GitRunner => {
  return async () => {
    throw new Error(message);
  };
};

const failingOn = (
  subcommand: string,
  message: string,
  manifest: Record<string, unknown> = MANIFEST,
): { runner: GitRunner; calls: Array<{ args: string[] }> } => {
  const calls: Array<{ args: string[] }> = [];
  const runner: GitRunner = async (args, options) => {
    calls.push({ args });
    if (args[0] === subcommand) {
      throw new Error(message);
    }
    if (args[0] === "clone") {
      const dest = args[args.length - 1]!;
      await fs.mkdir(dest, { recursive: true });
    }
    if (args[0] === "sparse-checkout" && options?.cwd) {
      const unitDir = path.join(options.cwd, `skillsets/${manifest.name}`);
      await fs.mkdir(unitDir, { recursive: true });
      await fs.writeFile(
        path.join(unitDir, "nori.json"),
        JSON.stringify(manifest, null, 2) + "\n",
        "utf8",
      );
    }
    return { stdout: "", stderr: "" };
  };
  return { runner, calls };
};

// ---------------------------------------------------------------------------
// Success
// ---------------------------------------------------------------------------

describe("publish success", () => {
  test("returns name, version, and tag on success", async () => {
    await seedCredentials("https://github.com/org/repo.git");
    const { runner } = makeSeedingRunner();
    const { fetcher } = makeMockFetcher();

    const result = succeeded(await publishUnit({ name: "my-skillset" }, tmp.env, runner, fetcher));

    expect(result.name).toBe("my-skillset");
    expect(result.version).toBe("1.2.0");
    expect(result.tag).toBe("skillsets/my-skillset@1.2.0");
  });

  test("writes nori.lock with correct content", async () => {
    await seedCredentials("https://github.com/org/repo.git");
    const { runner, snapshot } = makeSeedingRunner();
    const { fetcher } = makeMockFetcher();

    succeeded(await publishUnit({ name: "my-skillset" }, tmp.env, runner, fetcher));

    const tree = snapshot();
    const lockPath = "skillsets/my-skillset/nori.lock";
    expect(tree[lockPath]).toBeDefined();
    const lock = JSON.parse(tree[lockPath]!);
    expect(lock.lockfileVersion).toBe(1);
    expect(lock.unit).toBe("skillsets/my-skillset");
    expect(lock.version).toBe("1.2.0");
    expect(lock.resolved).toEqual(RESOLVED);
  });

  test("writes nori.lock with empty resolved when no deps", async () => {
    await seedCredentials("https://github.com/org/repo.git");
    const noDepsManifest = { name: "simple", version: "1.0.0", type: "skillset" };
    const { runner, snapshot } = makeSeedingRunner(noDepsManifest);
    const { fetcher } = makeMockFetcher({ resolved: {} });

    succeeded(await publishUnit({ name: "simple" }, tmp.env, runner, fetcher));

    const tree = snapshot();
    const lock = JSON.parse(tree["skillsets/simple/nori.lock"]!);
    expect(lock.resolved).toEqual({});
  });

  test("sends POST /resolve with correct body", async () => {
    await seedCredentials("https://github.com/org/repo.git");
    const { runner } = makeSeedingRunner();
    const { fetcher, requests } = makeMockFetcher();

    succeeded(await publishUnit({ name: "my-skillset" }, tmp.env, runner, fetcher));

    const resolveReq = requests.find((r) => r.url.includes("/api/resolve"));
    expect(resolveReq).toBeDefined();
    expect(resolveReq!.method).toBe("POST");
    expect(resolveReq!.headers.authorization).toBe("Bearer tok");
    expect(resolveReq!.body).toEqual({
      unit: "skillsets/my-skillset",
      version: "1.2.0",
      dependencies: { skills: { "my-skill": "1.0.0" } },
    });
  });

  test("sends POST /publish/tag after push", async () => {
    await seedCredentials("https://github.com/org/repo.git");
    const { runner } = makeSeedingRunner();
    const { fetcher, requests } = makeMockFetcher();

    succeeded(await publishUnit({ name: "my-skillset" }, tmp.env, runner, fetcher));

    const tagReq = requests.find((r) => r.url.includes("/api/publish/tag"));
    expect(tagReq).toBeDefined();
    expect(tagReq!.method).toBe("POST");
    expect(tagReq!.headers.authorization).toBe("Bearer tok");
    expect(tagReq!.body).toEqual({
      unit: "skillsets/my-skillset",
      version: "1.2.0",
    });
  });

  test("runs correct git sequence: clone, sparse-checkout, add+commit, push", async () => {
    await seedCredentials("https://github.com/org/repo.git");
    const { runner, calls } = makeSeedingRunner();
    const { fetcher } = makeMockFetcher();

    succeeded(await publishUnit({ name: "my-skillset" }, tmp.env, runner, fetcher));

    const subcommands = calls.map((c) => c.args[0]);
    expect(subcommands).toEqual(["clone", "sparse-checkout", "add", "commit", "push"]);
  });

  test("commits with message containing unit name and version", async () => {
    await seedCredentials("https://github.com/org/repo.git");
    const { runner, calls } = makeSeedingRunner();
    const { fetcher } = makeMockFetcher();

    succeeded(await publishUnit({ name: "my-skillset" }, tmp.env, runner, fetcher));

    const commitCall = calls.find((c) => c.args[0] === "commit");
    const commitMessage = commitCall!.args[commitCall!.args.indexOf("-m") + 1];
    expect(commitMessage).toContain("my-skillset");
    expect(commitMessage).toContain("1.2.0");
  });

  test("cleans up temp checkout on success", async () => {
    await seedCredentials("https://github.com/org/repo.git");
    const cloneDirs: string[] = [];
    const base = makeSeedingRunner();
    const wrappedRunner: GitRunner = async (args, options) => {
      if (args[0] === "clone") {
        cloneDirs.push(args[args.length - 1]!);
      }
      return base.runner(args, options);
    };
    const { fetcher } = makeMockFetcher();

    succeeded(await publishUnit({ name: "my-skillset" }, tmp.env, wrappedRunner, fetcher));

    expect(cloneDirs).toHaveLength(1);
    const exists = await fs
      .access(cloneDirs[0]!)
      .then(() => true)
      .catch(() => false);
    expect(exists).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Failures
// ---------------------------------------------------------------------------

describe("publish failures", () => {
  test("returns INVALID_NAME for an invalid unit name", async () => {
    await seedCredentials("https://github.com/org/repo.git");
    const { fetcher } = makeMockFetcher();

    const result = refused(
      await publishUnit(
        { name: "INVALID" },
        tmp.env,
        async () => ({ stdout: "", stderr: "" }),
        fetcher,
      ),
    );

    expect(result.code).toBe("INVALID_NAME");
    expect(result.usage).toBe(true);
  });

  test("returns NO_REPO when no repo URL is configured", async () => {
    await saveCredentials({ registrar: "https://noriskillsets.dev", token: "tok" }, tmp.env);
    const { fetcher } = makeMockFetcher();

    const result = refused(
      await publishUnit(
        { name: "my-skillset" },
        tmp.env,
        async () => ({ stdout: "", stderr: "" }),
        fetcher,
      ),
    );

    expect(result.code).toBe("NO_REPO");
  });

  test("returns GIT_ERROR when git clone fails", async () => {
    await seedCredentials("https://github.com/org/repo.git");
    const runner = failing("fatal: repository not found");
    const { fetcher } = makeMockFetcher();

    const result = refused(await publishUnit({ name: "my-skillset" }, tmp.env, runner, fetcher));

    expect(result.code).toBe("GIT_ERROR");
    expect(result.message).toContain("repository not found");
  });

  test("returns MANIFEST_NOT_FOUND when nori.json is missing from org repo", async () => {
    await seedCredentials("https://github.com/org/repo.git");
    const runner: GitRunner = async (args) => {
      if (args[0] === "clone") {
        const dest = args[args.length - 1]!;
        await fs.mkdir(dest, { recursive: true });
      }
      if (args[0] === "sparse-checkout") {
        // do not seed nori.json — simulate unit not on main
      }
      return { stdout: "", stderr: "" };
    };
    const { fetcher } = makeMockFetcher();

    const result = refused(await publishUnit({ name: "my-skillset" }, tmp.env, runner, fetcher));

    expect(result.code).toBe("MANIFEST_NOT_FOUND");
  });

  test("returns RESOLVE_FAILED when POST /resolve returns error", async () => {
    await seedCredentials("https://github.com/org/repo.git");
    const { runner } = makeSeedingRunner();
    const fetcher: Fetcher = async (url) => {
      if (url.includes("/api/resolve")) {
        return new Response(JSON.stringify({ error: "unresolvable dep" }), { status: 422 });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    };

    const result = refused(await publishUnit({ name: "my-skillset" }, tmp.env, runner, fetcher));

    expect(result.code).toBe("RESOLVE_FAILED");
  });

  test("returns GIT_ERROR when push fails", async () => {
    await seedCredentials("https://github.com/org/repo.git");
    const { runner } = failingOn("push", "permission denied");
    const { fetcher } = makeMockFetcher();

    const result = refused(await publishUnit({ name: "my-skillset" }, tmp.env, runner, fetcher));

    expect(result.code).toBe("GIT_ERROR");
    expect(result.message).toContain("permission denied");
  });

  test("returns TAG_FAILED when POST /publish/tag returns error", async () => {
    await seedCredentials("https://github.com/org/repo.git");
    const { runner } = makeSeedingRunner();
    const { fetcher } = makeMockFetcher(undefined, 409);

    const result = refused(await publishUnit({ name: "my-skillset" }, tmp.env, runner, fetcher));

    expect(result.code).toBe("TAG_FAILED");
  });

  test("cleans up temp checkout on failure", async () => {
    await seedCredentials("https://github.com/org/repo.git");
    const cloneDirs: string[] = [];
    const { runner: base } = failingOn("push", "permission denied");
    const runner: GitRunner = async (args, options) => {
      if (args[0] === "clone") {
        cloneDirs.push(args[args.length - 1]!);
      }
      return base(args, options);
    };
    const { fetcher } = makeMockFetcher();

    refused(await publishUnit({ name: "my-skillset" }, tmp.env, runner, fetcher));

    expect(cloneDirs).toHaveLength(1);
    const exists = await fs
      .access(cloneDirs[0]!)
      .then(() => true)
      .catch(() => false);
    expect(exists).toBe(false);
  });
});
