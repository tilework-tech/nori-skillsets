import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import * as tar from "tar";

import { syncCache, type SyncResult } from "./sync.js";
import type { Fetcher, Packument } from "../core/registrar.js";
import { saveCredentials } from "../core/credentials.js";
import { writeSkillset } from "../testing/skillsets.js";
import { makeTmpHome, type TmpHome } from "../testing/tmpHome.js";

let tmp: TmpHome;

beforeEach(async () => {
  tmp = await makeTmpHome();
});

afterEach(async () => {
  await tmp.cleanup();
});

const succeeded = (result: SyncResult) => {
  if (!result.ok) {
    throw new Error(`expected success, got ${result.code}: ${result.message}`);
  }
  return result;
};

const refused = (result: SyncResult) => {
  if (result.ok) {
    throw new Error(`expected failure, got success`);
  }
  return result;
};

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

let tarballDir: string;

beforeEach(async () => {
  tarballDir = await fs.mkdtemp(path.join(os.tmpdir(), "nori-sync-tarball-"));
});

afterEach(async () => {
  await fs.rm(tarballDir, { recursive: true, force: true });
});

const makeTarballBuffer = async (
  name: string,
  version: string,
  type: "skillset" | "skill" | "subagent" = "skillset",
): Promise<Buffer> => {
  const sourceDir = path.join(tarballDir, "tar-source", "package");
  await fs.mkdir(sourceDir, { recursive: true });
  await fs.writeFile(
    path.join(sourceDir, "nori.json"),
    JSON.stringify({ name, version, type }, null, 2),
  );
  const tarPath = path.join(tarballDir, "test.tgz");
  await tar.create({ gzip: true, file: tarPath, cwd: path.join(tarballDir, "tar-source") }, [
    "package",
  ]);
  const buffer = await fs.readFile(tarPath);
  await fs.rm(path.join(tarballDir, "tar-source"), { recursive: true, force: true });
  return buffer;
};

const makeStubbedFetcher = (
  packuments: Record<string, Packument | number>,
  tarballs: Record<string, Buffer>,
): Fetcher => {
  return async (url: string) => {
    const tarballMatch = Object.entries(tarballs).find(([pattern]) => url.includes(pattern));
    if (tarballMatch) {
      return new Response(tarballMatch[1], { status: 200 });
    }
    const packumentMatch = Object.entries(packuments).find(([pattern]) => url.includes(pattern));
    if (!packumentMatch) {
      return new Response(JSON.stringify({ error: "not found" }), { status: 404 });
    }
    const [, value] = packumentMatch;
    if (typeof value === "number") {
      return new Response(JSON.stringify({ error: "error" }), { status: value });
    }
    return new Response(JSON.stringify(value), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
};

const seedCredentials = async (): Promise<void> => {
  await saveCredentials({ registrar: "https://noriskillsets.dev", token: "tok" }, tmp.env);
};

// ---------------------------------------------------------------------------
// Not logged in
// ---------------------------------------------------------------------------

describe("credentials", () => {
  test("fails with NOT_LOGGED_IN when no credentials are stored", async () => {
    await writeSkillset(tmp, "alpha", { version: "1.0.0" });

    const result = refused(await syncCache(tmp.env));
    expect(result.code).toBe("NOT_LOGGED_IN");
  });
});

// ---------------------------------------------------------------------------
// Sync with updates available
// ---------------------------------------------------------------------------

describe("sync with updates", () => {
  test("updates a cached unit when the registrar has a newer version", async () => {
    await seedCredentials();
    await writeSkillset(tmp, "alpha", { version: "1.0.0" });

    const tarball = await makeTarballBuffer("alpha", "2.0.0");
    const shasum = crypto.createHash("sha1").update(tarball).digest("hex");
    const pack = packument("alpha", "skillset", {
      "1.0.0": { tarball: "https://noriskillsets.dev/tarball/alpha/1.0.0" },
      "2.0.0": { tarball: "https://noriskillsets.dev/tarball/alpha/2.0.0", shasum },
    });
    const fetcher = makeStubbedFetcher(
      { "/api/skillsets/alpha": pack },
      { "/tarball/alpha/2.0.0": tarball },
    );

    const result = succeeded(await syncCache(tmp.env, fetcher));
    expect(result.updated).toHaveLength(1);
    expect(result.updated[0]!.name).toBe("alpha");
    expect(result.updated[0]!.from).toBe("1.0.0");
    expect(result.updated[0]!.to).toBe("2.0.0");
    expect(result.current).toHaveLength(0);

    const onDisk = JSON.parse(
      await fs.readFile(path.join(result.updated[0]!.dir, "nori.json"), "utf8"),
    );
    expect(onDisk.version).toBe("2.0.0");
  });

  test("reports a unit as current when the registrar has the same version", async () => {
    await seedCredentials();
    await writeSkillset(tmp, "alpha", { version: "1.0.0" });

    const tarball = await makeTarballBuffer("alpha", "1.0.0");
    const pack = packument("alpha", "skillset", {
      "1.0.0": {
        tarball: "https://noriskillsets.dev/tarball/alpha/1.0.0",
        shasum: crypto.createHash("sha1").update(tarball).digest("hex"),
      },
    });
    const fetcher = makeStubbedFetcher({ "/api/skillsets/alpha": pack }, {});

    const result = succeeded(await syncCache(tmp.env, fetcher));
    expect(result.current).toHaveLength(1);
    expect(result.current[0]!.name).toBe("alpha");
    expect(result.current[0]!.version).toBe("1.0.0");
    expect(result.updated).toHaveLength(0);
  });

  test("handles a mix of updated and current units", async () => {
    await seedCredentials();
    await writeSkillset(tmp, "alpha", { version: "1.0.0" });
    await writeSkillset(tmp, "beta", { version: "2.0.0" });

    const alphaV2 = await makeTarballBuffer("alpha", "2.0.0");
    const alphaPack = packument("alpha", "skillset", {
      "1.0.0": { tarball: "https://noriskillsets.dev/tarball/alpha/1.0.0" },
      "2.0.0": {
        tarball: "https://noriskillsets.dev/tarball/alpha/2.0.0",
        shasum: crypto.createHash("sha1").update(alphaV2).digest("hex"),
      },
    });
    const betaPack = packument("beta", "skillset", {
      "2.0.0": { tarball: "https://noriskillsets.dev/tarball/beta/2.0.0" },
    });
    const fetcher = makeStubbedFetcher(
      { "/api/skillsets/alpha": alphaPack, "/api/skillsets/beta": betaPack },
      { "/tarball/alpha/2.0.0": alphaV2 },
    );

    const result = succeeded(await syncCache(tmp.env, fetcher));
    expect(result.updated).toHaveLength(1);
    expect(result.updated[0]!.name).toBe("alpha");
    expect(result.current).toHaveLength(1);
    expect(result.current[0]!.name).toBe("beta");
  });
});

// ---------------------------------------------------------------------------
// Empty cache
// ---------------------------------------------------------------------------

describe("empty cache", () => {
  test("succeeds with empty results when the cache is empty", async () => {
    await seedCredentials();

    const fetcher = makeStubbedFetcher({}, {});
    const result = succeeded(await syncCache(tmp.env, fetcher));
    expect(result.updated).toHaveLength(0);
    expect(result.current).toHaveLength(0);
    expect(result.failed).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// Failures
// ---------------------------------------------------------------------------

describe("failures", () => {
  test("reports a unit that the registrar cannot find as failed", async () => {
    await seedCredentials();
    await writeSkillset(tmp, "unknown-skillset", { version: "1.0.0" });

    const fetcher = makeStubbedFetcher({}, {});

    const result = succeeded(await syncCache(tmp.env, fetcher));
    expect(result.failed).toHaveLength(1);
    expect(result.failed[0]!.name).toBe("unknown-skillset");
    expect(result.failed[0]!.code).toBe("NOT_FOUND");
  });

  test("reports a server error as failed without stopping other units", async () => {
    await seedCredentials();
    await writeSkillset(tmp, "alpha", { version: "1.0.0" });
    await writeSkillset(tmp, "beta", { version: "1.0.0" });

    const betaPack = packument("beta", "skillset", {
      "1.0.0": { tarball: "https://noriskillsets.dev/tarball/beta/1.0.0" },
    });
    const fetcher = makeStubbedFetcher(
      { "/api/skillsets/alpha": 500, "/api/skillsets/beta": betaPack },
      {},
    );

    const result = succeeded(await syncCache(tmp.env, fetcher));
    expect(result.failed).toHaveLength(1);
    expect(result.failed[0]!.name).toBe("alpha");
    expect(result.current).toHaveLength(1);
    expect(result.current[0]!.name).toBe("beta");
  });
});

// ---------------------------------------------------------------------------
// Broken manifests
// ---------------------------------------------------------------------------

describe("broken manifests", () => {
  test("carries listUnits problems through to the result", async () => {
    await seedCredentials();
    await writeSkillset(tmp, "good", { version: "1.0.0" });
    await writeSkillset(tmp, "broken", { rawManifest: "not json at all" });

    const goodPack = packument("good", "skillset", {
      "1.0.0": { tarball: "https://noriskillsets.dev/tarball/good/1.0.0" },
    });
    const fetcher = makeStubbedFetcher({ "/api/skillsets/good": goodPack }, {});

    const result = succeeded(await syncCache(tmp.env, fetcher));
    expect(result.current).toHaveLength(1);
    expect(result.current[0]!.name).toBe("good");
    expect(result.problems).toHaveLength(1);
    expect(result.problems[0]!.name).toBe("broken");
  });
});
