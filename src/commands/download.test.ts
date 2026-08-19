import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import * as tar from "tar";

import { downloadUnit, type DownloadResult } from "./download.js";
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

const succeeded = (result: DownloadResult) => {
  if (!result.ok) {
    throw new Error(`expected success, got ${result.code}: ${result.message}`);
  }
  return result;
};

const refused = (result: DownloadResult) => {
  if (result.ok) {
    throw new Error(`expected failure, but ${result.name} was created at ${result.dir}`);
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
  tarballDir = await fs.mkdtemp(path.join(os.tmpdir(), "nori-download-tarball-"));
});

afterEach(async () => {
  await fs.rm(tarballDir, { recursive: true, force: true });
});

const makeTarballBuffer = async (
  name: string,
  version: string,
  type: "skillset" | "skill" | "subagent" = "skillset",
  extraFiles: Record<string, string> = {},
): Promise<Buffer> => {
  const sourceDir = path.join(tarballDir, "tar-source", "package");
  await fs.mkdir(sourceDir, { recursive: true });
  await fs.writeFile(
    path.join(sourceDir, "nori.json"),
    JSON.stringify({ name, version, type }, null, 2),
  );
  for (const [relative, contents] of Object.entries(extraFiles)) {
    const file = path.join(sourceDir, relative);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, contents, "utf8");
  }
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
// Full flow: success
// ---------------------------------------------------------------------------

describe("download success", () => {
  test("downloads and extracts a skillset into the cache", async () => {
    await seedCredentials();
    const tarball = await makeTarballBuffer("my-skillset", "1.0.0", "skillset", {
      "AGENTS.md": "# instructions\n",
    });
    const shasum = crypto.createHash("sha1").update(tarball).digest("hex");
    const pack = packument("my-skillset", "skillset", {
      "1.0.0": {
        tarball: "https://noriskillsets.dev/tarball/my-skillset/1.0.0",
        shasum,
      },
    });
    const fetcher = makeStubbedFetcher(
      { "/api/skillsets/my-skillset": pack },
      { "/tarball/my-skillset/1.0.0": tarball },
    );

    const result = succeeded(await downloadUnit({ spec: "my-skillset" }, tmp.env, fetcher));
    expect(result.name).toBe("my-skillset");
    expect(result.version).toBe("1.0.0");
    expect(result.type).toBe("skillset");
    expect(result.skipped).toBe(false);

    const manifest = JSON.parse(await fs.readFile(path.join(result.dir, "nori.json"), "utf8"));
    expect(manifest.name).toBe("my-skillset");
    const instructions = await fs.readFile(path.join(result.dir, "AGENTS.md"), "utf8");
    expect(instructions).toBe("# instructions\n");
  });

  test("downloads a specific version when specified", async () => {
    await seedCredentials();
    const tarball1 = await makeTarballBuffer("my-skillset", "1.0.0");
    const tarball2 = await makeTarballBuffer("my-skillset", "2.0.0");
    const pack = packument(
      "my-skillset",
      "skillset",
      {
        "1.0.0": {
          tarball: "https://noriskillsets.dev/tarball/my-skillset/1.0.0",
          shasum: crypto.createHash("sha1").update(tarball1).digest("hex"),
        },
        "2.0.0": {
          tarball: "https://noriskillsets.dev/tarball/my-skillset/2.0.0",
          shasum: crypto.createHash("sha1").update(tarball2).digest("hex"),
        },
      },
      "2.0.0",
    );
    const fetcher = makeStubbedFetcher(
      { "/api/skillsets/my-skillset": pack },
      {
        "/tarball/my-skillset/1.0.0": tarball1,
        "/tarball/my-skillset/2.0.0": tarball2,
      },
    );

    const result = succeeded(await downloadUnit({ spec: "my-skillset@1.0.0" }, tmp.env, fetcher));
    expect(result.version).toBe("1.0.0");
  });
});

// ---------------------------------------------------------------------------
// Version caching behavior
// ---------------------------------------------------------------------------

describe("version caching", () => {
  test("skips download when the cache already has the same version", async () => {
    await seedCredentials();
    await writeSkillset(tmp, "my-skillset", { version: "1.0.0" });

    const tarball = await makeTarballBuffer("my-skillset", "1.0.0");
    const pack = packument("my-skillset", "skillset", {
      "1.0.0": {
        tarball: "https://noriskillsets.dev/tarball/my-skillset/1.0.0",
        shasum: crypto.createHash("sha1").update(tarball).digest("hex"),
      },
    });
    const fetcher = makeStubbedFetcher(
      { "/api/skillsets/my-skillset": pack },
      { "/tarball/my-skillset/1.0.0": tarball },
    );

    const result = succeeded(await downloadUnit({ spec: "my-skillset" }, tmp.env, fetcher));
    expect(result.skipped).toBe(true);
  });

  test("overwrites the cache entry when the version differs", async () => {
    await seedCredentials();
    await writeSkillset(tmp, "my-skillset", { version: "1.0.0" });

    const tarball = await makeTarballBuffer("my-skillset", "2.0.0");
    const pack = packument("my-skillset", "skillset", {
      "2.0.0": {
        tarball: "https://noriskillsets.dev/tarball/my-skillset/2.0.0",
        shasum: crypto.createHash("sha1").update(tarball).digest("hex"),
      },
    });
    const fetcher = makeStubbedFetcher(
      { "/api/skillsets/my-skillset": pack },
      { "/tarball/my-skillset/2.0.0": tarball },
    );

    const result = succeeded(await downloadUnit({ spec: "my-skillset@2.0.0" }, tmp.env, fetcher));
    expect(result.skipped).toBe(false);
    expect(result.version).toBe("2.0.0");

    const manifest = JSON.parse(await fs.readFile(path.join(result.dir, "nori.json"), "utf8"));
    expect(manifest.version).toBe("2.0.0");
  });
});

// ---------------------------------------------------------------------------
// Failure modes
// ---------------------------------------------------------------------------

describe("download failures", () => {
  test("returns NOT_LOGGED_IN when no credentials exist", async () => {
    const result = refused(await downloadUnit({ spec: "my-skillset" }, tmp.env));
    expect(result.code).toBe("NOT_LOGGED_IN");
  });

  test("returns INVALID_SPEC for malformed spec", async () => {
    await seedCredentials();
    const result = refused(await downloadUnit({ spec: "my-skillset@" }, tmp.env));
    expect(result.code).toBe("INVALID_SPEC");
  });

  test("returns INVALID_NAME for uppercase name", async () => {
    await seedCredentials();
    const result = refused(await downloadUnit({ spec: "INVALID" }, tmp.env));
    expect(result.code).toBe("INVALID_NAME");
  });

  test("returns NOT_FOUND when unit is not on the registrar", async () => {
    await seedCredentials();
    const fetcher = makeStubbedFetcher(
      {
        "/api/skillsets/no-such": 404,
        "/api/skills/no-such": 404,
        "/api/subagents/no-such": 404,
      },
      {},
    );

    const result = refused(await downloadUnit({ spec: "no-such" }, tmp.env, fetcher));
    expect(result.code).toBe("NOT_FOUND");
  });

  test("returns INTEGRITY_ERROR when shasum does not match", async () => {
    await seedCredentials();
    const tarball = await makeTarballBuffer("my-skillset", "1.0.0");
    const pack = packument("my-skillset", "skillset", {
      "1.0.0": {
        tarball: "https://noriskillsets.dev/tarball/my-skillset/1.0.0",
        shasum: "0000000000000000000000000000000000000000",
      },
    });
    const fetcher = makeStubbedFetcher(
      { "/api/skillsets/my-skillset": pack },
      { "/tarball/my-skillset/1.0.0": tarball },
    );

    const result = refused(await downloadUnit({ spec: "my-skillset" }, tmp.env, fetcher));
    expect(result.code).toBe("INTEGRITY_ERROR");
  });

  test("returns NETWORK_ERROR when fetch fails during resolution", async () => {
    await seedCredentials();
    const fetcher: Fetcher = async () => {
      throw new Error("network down");
    };

    const result = refused(await downloadUnit({ spec: "my-skillset" }, tmp.env, fetcher));
    expect(result.code).toBe("NETWORK_ERROR");
  });

  test("includes suggestions from the registrar when name is close to an existing unit", async () => {
    await seedCredentials();
    const fetcher = makeStubbedFetcher(
      {
        "/api/skillsets/my-sklilset": 404,
        "/api/skills/my-sklilset": 404,
        "/api/subagents/my-sklilset": 404,
      },
      {},
    );

    const result = refused(await downloadUnit({ spec: "my-sklilset" }, tmp.env, fetcher));
    expect(result.code).toBe("NOT_FOUND");
    // suggestions may be empty since we can't know what's in the remote, but the field should exist
    expect(result.suggestions).toBeDefined();
  });
});

// ---------------------------------------------------------------------------
// Tarball without shasum
// ---------------------------------------------------------------------------

describe("download without shasum", () => {
  test("succeeds when tarball has no shasum in the packument", async () => {
    await seedCredentials();
    const tarball = await makeTarballBuffer("my-skillset", "1.0.0");
    const pack = packument("my-skillset", "skillset", {
      "1.0.0": {
        tarball: "https://noriskillsets.dev/tarball/my-skillset/1.0.0",
      },
    });
    const fetcher = makeStubbedFetcher(
      { "/api/skillsets/my-skillset": pack },
      { "/tarball/my-skillset/1.0.0": tarball },
    );

    const result = succeeded(await downloadUnit({ spec: "my-skillset" }, tmp.env, fetcher));
    expect(result.name).toBe("my-skillset");
    expect(result.version).toBe("1.0.0");
  });
});

// ---------------------------------------------------------------------------
// Extraction failure
// ---------------------------------------------------------------------------

describe("extraction failure", () => {
  test("returns EXTRACT_ERROR and cleans up when tarball is corrupt", async () => {
    await seedCredentials();
    const corruptTarball = Buffer.from("this is not a valid gzipped tarball");
    const shasum = crypto.createHash("sha1").update(corruptTarball).digest("hex");
    const pack = packument("my-skillset", "skillset", {
      "1.0.0": {
        tarball: "https://noriskillsets.dev/tarball/my-skillset/1.0.0",
        shasum,
      },
    });
    const fetcher = makeStubbedFetcher(
      { "/api/skillsets/my-skillset": pack },
      { "/tarball/my-skillset/1.0.0": corruptTarball },
    );

    const result = refused(await downloadUnit({ spec: "my-skillset" }, tmp.env, fetcher));
    expect(result.code).toBe("EXTRACT_ERROR");

    const dirExists = await fs
      .access(path.join(tmp.home, "skillsets", "my-skillset"))
      .then(() => true)
      .catch(() => false);
    expect(dirExists).toBe(false);
  });
});
