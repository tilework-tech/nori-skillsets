import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import * as tar from "tar";

import { downloadUnit, type DownloadResult } from "./download.js";
import type { Fetcher } from "../core/registrar.js";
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

const unitEnvelope = (
  name: string,
  type: "skillset" | "skill" | "subagent",
  versions: string[],
) => ({
  unit: {
    path: `${type}s/${name}`,
    type,
    name,
    state: "published",
    versions,
  },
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
  units: Record<string, object | number>,
  archives: Record<string, Buffer>,
  deps?: Record<string, object | number>,
): Fetcher => {
  return async (url: string) => {
    const archiveMatch = Object.entries(archives).find(([pattern]) => url.includes(pattern));
    if (archiveMatch) {
      return new Response(archiveMatch[1], { status: 200 });
    }
    if (deps) {
      const depsMatch = Object.entries(deps).find(([pattern]) => url.includes(pattern));
      if (depsMatch) {
        const [, value] = depsMatch;
        if (typeof value === "number") {
          return new Response(JSON.stringify({ error: { code: "ERROR", message: "error" } }), {
            status: value,
          });
        }
        return new Response(JSON.stringify(value), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
    }
    const unitMatch = Object.entries(units).find(([pattern]) => url.includes(pattern));
    if (!unitMatch) {
      return new Response(JSON.stringify({ error: { code: "NOT_FOUND", message: "not found" } }), {
        status: 404,
      });
    }
    const [, value] = unitMatch;
    if (typeof value === "number") {
      return new Response(JSON.stringify({ error: { code: "ERROR", message: "server error" } }), {
        status: value,
      });
    }
    return new Response(JSON.stringify(value), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
};

const depsResponse = (
  unit: string,
  dependencies: Array<{ type: string; name: string; version: string; relation?: string }>,
) => ({
  unit,
  commit: "abc123",
  dependencies: dependencies.map((d) => ({
    path: `${d.type}s/${d.name}`,
    type: d.type,
    name: d.name,
    relation: d.relation ?? "direct",
    version: d.version,
    sha: null,
    state: "published",
  })),
});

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
    const fetcher = makeStubbedFetcher(
      { "/api/units/skillsets/my-skillset": unitEnvelope("my-skillset", "skillset", ["1.0.0"]) },
      { "/api/units/skillsets/my-skillset/archive": tarball },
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
    const fetcher = makeStubbedFetcher(
      {
        "/api/units/skillsets/my-skillset": unitEnvelope("my-skillset", "skillset", [
          "1.0.0",
          "2.0.0",
        ]),
      },
      {
        "/archive?version=1.0.0": tarball1,
        "/archive?version=2.0.0": tarball2,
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

    const fetcher = makeStubbedFetcher(
      { "/api/units/skillsets/my-skillset": unitEnvelope("my-skillset", "skillset", ["1.0.0"]) },
      {},
    );

    const result = succeeded(await downloadUnit({ spec: "my-skillset" }, tmp.env, fetcher));
    expect(result.skipped).toBe(true);
  });

  test("overwrites the cache entry when the version differs", async () => {
    await seedCredentials();
    await writeSkillset(tmp, "my-skillset", { version: "1.0.0" });

    const tarball = await makeTarballBuffer("my-skillset", "2.0.0");
    const fetcher = makeStubbedFetcher(
      { "/api/units/skillsets/my-skillset": unitEnvelope("my-skillset", "skillset", ["2.0.0"]) },
      { "/api/units/skillsets/my-skillset/archive": tarball },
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
    const fetcher = makeStubbedFetcher({}, {});

    const result = refused(await downloadUnit({ spec: "no-such" }, tmp.env, fetcher));
    expect(result.code).toBe("NOT_FOUND");
  });

  test("returns NETWORK_ERROR when fetch fails during resolution", async () => {
    await seedCredentials();
    const fetcher: Fetcher = async () => {
      throw new Error("network down");
    };

    const result = refused(await downloadUnit({ spec: "my-skillset" }, tmp.env, fetcher));
    expect(result.code).toBe("NETWORK_ERROR");
  });

  test("includes suggestions field when unit is not found", async () => {
    await seedCredentials();
    const fetcher = makeStubbedFetcher({}, {});

    const result = refused(await downloadUnit({ spec: "my-sklilset" }, tmp.env, fetcher));
    expect(result.code).toBe("NOT_FOUND");
    expect(result.suggestions).toBeDefined();
  });
});

// ---------------------------------------------------------------------------
// Extraction failure
// ---------------------------------------------------------------------------

describe("extraction failure", () => {
  test("returns EXTRACT_ERROR and cleans up when tarball is corrupt", async () => {
    await seedCredentials();
    const corruptTarball = Buffer.from("this is not a valid gzipped tarball");
    const fetcher = makeStubbedFetcher(
      { "/api/units/skillsets/my-skillset": unitEnvelope("my-skillset", "skillset", ["1.0.0"]) },
      { "/api/units/skillsets/my-skillset/archive": corruptTarball },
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

// ---------------------------------------------------------------------------
// Dependency materialization
// ---------------------------------------------------------------------------

describe("dependency materialization", () => {
  const makeCustomTarball = async (
    name: string,
    manifest: Record<string, unknown>,
    extraFiles: Record<string, string> = {},
  ): Promise<Buffer> => {
    const sourceDir = path.join(tarballDir, `${name}-source`, "package");
    await fs.mkdir(sourceDir, { recursive: true });
    await fs.writeFile(path.join(sourceDir, "nori.json"), JSON.stringify(manifest));
    for (const [rel, contents] of Object.entries(extraFiles)) {
      const file = path.join(sourceDir, rel);
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, contents);
    }
    const tarPath = path.join(tarballDir, `${name}.tgz`);
    await tar.create({ gzip: true, file: tarPath, cwd: path.join(tarballDir, `${name}-source`) }, [
      "package",
    ]);
    const buffer = await fs.readFile(tarPath);
    await fs.rm(path.join(tarballDir, `${name}-source`), { recursive: true, force: true });
    return buffer;
  };

  test("downloads and materializes a direct skill dependency", async () => {
    await seedCredentials();
    const rootBuffer = await makeCustomTarball(
      "my-skillset",
      {
        name: "my-skillset",
        version: "1.0.0",
        type: "skillset",
        dependencies: { skills: { "bar-skill": "1.0.0" } },
      },
      { "AGENTS.md": "# root instructions\n" },
    );

    const depTarball = await makeTarballBuffer("bar-skill", "1.0.0", "skill", {
      "SKILL.md": "# bar skill\n",
    });

    const fetcher = makeStubbedFetcher(
      {
        "/api/units/skillsets/my-skillset": unitEnvelope("my-skillset", "skillset", ["1.0.0"]),
        "/api/units/skills/bar-skill": unitEnvelope("bar-skill", "skill", ["1.0.0"]),
      },
      {
        "/api/units/skillsets/my-skillset/archive": rootBuffer,
        "/api/units/skills/bar-skill/archive": depTarball,
      },
      {
        "/api/units/skillsets/my-skillset/deps": depsResponse("skillsets/my-skillset", [
          { type: "skill", name: "bar-skill", version: "1.0.0" },
        ]),
      },
    );

    const result = succeeded(await downloadUnit({ spec: "my-skillset" }, tmp.env, fetcher));
    expect(result.skipped).toBe(false);

    const skillPath = path.join(result.dir, "skills", "bar-skill", "SKILL.md");
    const skillContents = await fs.readFile(skillPath, "utf8");
    expect(skillContents).toBe("# bar skill\n");

    const depDir = path.join(tmp.home, "skillsets", "bar-skill");
    const depManifest = JSON.parse(await fs.readFile(path.join(depDir, "nori.json"), "utf8"));
    expect(depManifest.name).toBe("bar-skill");
    expect(depManifest.version).toBe("1.0.0");

    expect(result.deps).toHaveLength(1);
    expect(result.deps![0]!.name).toBe("bar-skill");
    expect(result.deps![0]!.type).toBe("skill");
    expect(result.deps![0]!.version).toBe("1.0.0");
  });

  test("downloads and materializes a direct subagent dependency", async () => {
    await seedCredentials();
    const rootBuffer = await makeCustomTarball("my-skillset", {
      name: "my-skillset",
      version: "1.0.0",
      type: "skillset",
      dependencies: { subagents: { "bar-sub": "1.0.0" } },
    });

    const depTarball = await makeTarballBuffer("bar-sub", "1.0.0", "subagent", {
      "SUBAGENT.md": "# bar subagent\n",
    });

    const fetcher = makeStubbedFetcher(
      {
        "/api/units/skillsets/my-skillset": unitEnvelope("my-skillset", "skillset", ["1.0.0"]),
        "/api/units/subagents/bar-sub": unitEnvelope("bar-sub", "subagent", ["1.0.0"]),
      },
      {
        "/api/units/skillsets/my-skillset/archive": rootBuffer,
        "/api/units/subagents/bar-sub/archive": depTarball,
      },
      {
        "/api/units/skillsets/my-skillset/deps": depsResponse("skillsets/my-skillset", [
          { type: "subagent", name: "bar-sub", version: "1.0.0" },
        ]),
      },
    );

    const result = succeeded(await downloadUnit({ spec: "my-skillset" }, tmp.env, fetcher));

    const subagentPath = path.join(result.dir, "subagents", "bar-sub", "SUBAGENT.md");
    const subagentContents = await fs.readFile(subagentPath, "utf8");
    expect(subagentContents).toBe("# bar subagent\n");

    expect(result.deps).toHaveLength(1);
    expect(result.deps![0]!.type).toBe("subagent");
  });

  test("materializes transitive dependencies (A -> B -> C)", async () => {
    await seedCredentials();

    const aTarball = await makeCustomTarball(
      "skillset-a",
      {
        name: "skillset-a",
        version: "1.0.0",
        type: "skillset",
        dependencies: { skills: { "skill-b": "1.0.0" } },
      },
      { "AGENTS.md": "# A\n" },
    );
    const bTarball = await makeCustomTarball(
      "skill-b",
      {
        name: "skill-b",
        version: "1.0.0",
        type: "skill",
        dependencies: { skills: { "skill-c": "1.0.0" } },
      },
      { "SKILL.md": "# B\n" },
    );
    const cTarball = await makeCustomTarball(
      "skill-c",
      { name: "skill-c", version: "1.0.0", type: "skill" },
      { "SKILL.md": "# C\n" },
    );

    const fetcher = makeStubbedFetcher(
      {
        "/api/units/skillsets/skillset-a": unitEnvelope("skillset-a", "skillset", ["1.0.0"]),
        "/api/units/skills/skill-b": unitEnvelope("skill-b", "skill", ["1.0.0"]),
        "/api/units/skills/skill-c": unitEnvelope("skill-c", "skill", ["1.0.0"]),
      },
      {
        "/api/units/skillsets/skillset-a/archive": aTarball,
        "/api/units/skills/skill-b/archive": bTarball,
        "/api/units/skills/skill-c/archive": cTarball,
      },
      {
        "/api/units/skillsets/skillset-a/deps": depsResponse("skillsets/skillset-a", [
          { type: "skill", name: "skill-b", version: "1.0.0" },
          { type: "skill", name: "skill-c", version: "1.0.0", relation: "indirect" },
        ]),
      },
    );

    const result = succeeded(await downloadUnit({ spec: "skillset-a" }, tmp.env, fetcher));

    const bContents = await fs.readFile(
      path.join(result.dir, "skills", "skill-b", "SKILL.md"),
      "utf8",
    );
    expect(bContents).toBe("# B\n");

    const cContents = await fs.readFile(
      path.join(result.dir, "skills", "skill-c", "SKILL.md"),
      "utf8",
    );
    expect(cContents).toBe("# C\n");

    expect(result.deps).toHaveLength(2);
    const depNames = result.deps!.map((d) => d.name).sort();
    expect(depNames).toEqual(["skill-b", "skill-c"]);
  });

  test("uses server-resolved versions from /deps (replaces nori.lock)", async () => {
    await seedCredentials();

    const rootBuffer = await makeCustomTarball("my-skillset", {
      name: "my-skillset",
      version: "1.0.0",
      type: "skillset",
      dependencies: { skills: { "bar-skill": "1.0.0" } },
    });

    const depTarball = await makeTarballBuffer("bar-skill", "1.4.0", "skill", {
      "SKILL.md": "# locked version\n",
    });

    const fetcher = makeStubbedFetcher(
      {
        "/api/units/skillsets/my-skillset": unitEnvelope("my-skillset", "skillset", ["1.0.0"]),
        "/api/units/skills/bar-skill": unitEnvelope("bar-skill", "skill", [
          "1.0.0",
          "1.4.0",
          "2.0.0",
        ]),
      },
      {
        "/api/units/skillsets/my-skillset/archive": rootBuffer,
        "/api/units/skills/bar-skill/archive": depTarball,
      },
      {
        "/api/units/skillsets/my-skillset/deps": depsResponse("skillsets/my-skillset", [
          { type: "skill", name: "bar-skill", version: "1.4.0" },
        ]),
      },
    );

    const result = succeeded(await downloadUnit({ spec: "my-skillset" }, tmp.env, fetcher));

    expect(result.deps).toHaveLength(1);
    expect(result.deps![0]!.version).toBe("1.4.0");
  });

  test("best effort: one dep fails, others succeed", async () => {
    await seedCredentials();

    const rootBuffer = await makeCustomTarball("my-skillset", {
      name: "my-skillset",
      version: "1.0.0",
      type: "skillset",
      dependencies: { skills: { "good-skill": "1.0.0", "bad-skill": "1.0.0" } },
    });

    const goodTarball = await makeTarballBuffer("good-skill", "1.0.0", "skill", {
      "SKILL.md": "# good\n",
    });

    const fetcher = makeStubbedFetcher(
      {
        "/api/units/skillsets/my-skillset": unitEnvelope("my-skillset", "skillset", ["1.0.0"]),
        "/api/units/skills/good-skill": unitEnvelope("good-skill", "skill", ["1.0.0"]),
      },
      {
        "/api/units/skillsets/my-skillset/archive": rootBuffer,
        "/api/units/skills/good-skill/archive": goodTarball,
      },
      {
        "/api/units/skillsets/my-skillset/deps": depsResponse("skillsets/my-skillset", [
          { type: "skill", name: "good-skill", version: "1.0.0" },
          { type: "skill", name: "bad-skill", version: "1.0.0" },
        ]),
      },
    );

    const result = succeeded(await downloadUnit({ spec: "my-skillset" }, tmp.env, fetcher));

    const goodPath = path.join(result.dir, "skills", "good-skill", "SKILL.md");
    const goodContents = await fs.readFile(goodPath, "utf8");
    expect(goodContents).toBe("# good\n");

    expect(result.deps).toHaveLength(1);
    expect(result.deps![0]!.name).toBe("good-skill");
    expect(result.depProblems).toHaveLength(1);
    expect(result.depProblems![0]!.name).toBe("bad-skill");
  });

  test("handles dependency cycles without infinite loop", async () => {
    await seedCredentials();

    const rootBuffer = await makeCustomTarball("my-skillset", {
      name: "my-skillset",
      version: "1.0.0",
      type: "skillset",
      dependencies: { skills: { "cycle-a": "1.0.0" } },
    });

    const aTarball = await makeCustomTarball(
      "cycle-a",
      {
        name: "cycle-a",
        version: "1.0.0",
        type: "skill",
        dependencies: { skills: { "cycle-b": "1.0.0" } },
      },
      { "SKILL.md": "# A\n" },
    );
    const bTarball = await makeCustomTarball(
      "cycle-b",
      {
        name: "cycle-b",
        version: "1.0.0",
        type: "skill",
        dependencies: { skills: { "cycle-a": "1.0.0" } },
      },
      { "SKILL.md": "# B\n" },
    );

    const fetcher = makeStubbedFetcher(
      {
        "/api/units/skillsets/my-skillset": unitEnvelope("my-skillset", "skillset", ["1.0.0"]),
        "/api/units/skills/cycle-a": unitEnvelope("cycle-a", "skill", ["1.0.0"]),
        "/api/units/skills/cycle-b": unitEnvelope("cycle-b", "skill", ["1.0.0"]),
      },
      {
        "/api/units/skillsets/my-skillset/archive": rootBuffer,
        "/api/units/skills/cycle-a/archive": aTarball,
        "/api/units/skills/cycle-b/archive": bTarball,
      },
      {
        "/api/units/skillsets/my-skillset/deps": depsResponse("skillsets/my-skillset", [
          { type: "skill", name: "cycle-a", version: "1.0.0" },
          { type: "skill", name: "cycle-b", version: "1.0.0" },
        ]),
      },
    );

    const result = succeeded(await downloadUnit({ spec: "my-skillset" }, tmp.env, fetcher));

    expect(result.deps).toHaveLength(2);
    const depNames = result.deps!.map((d) => d.name).sort();
    expect(depNames).toEqual(["cycle-a", "cycle-b"]);
  });

  test("no dependencies field means no materialization", async () => {
    await seedCredentials();
    const tarball = await makeTarballBuffer("simple", "1.0.0", "skillset", {
      "AGENTS.md": "# simple\n",
    });
    const fetcher = makeStubbedFetcher(
      { "/api/units/skillsets/simple": unitEnvelope("simple", "skillset", ["1.0.0"]) },
      { "/api/units/skillsets/simple/archive": tarball },
    );

    const result = succeeded(await downloadUnit({ spec: "simple" }, tmp.env, fetcher));
    expect(result.deps).toBeUndefined();
    expect(result.depProblems).toBeUndefined();
  });

  test("skipped download does not re-materialize deps", async () => {
    await seedCredentials();
    await writeSkillset(tmp, "my-skillset", {
      version: "1.0.0",
      dependencies: { skills: { "bar-skill": "1.0.0" } },
    });

    const fetcher = makeStubbedFetcher(
      { "/api/units/skillsets/my-skillset": unitEnvelope("my-skillset", "skillset", ["1.0.0"]) },
      {},
    );

    const result = succeeded(await downloadUnit({ spec: "my-skillset" }, tmp.env, fetcher));
    expect(result.skipped).toBe(true);
    expect(result.deps).toBeUndefined();
    expect(result.depProblems).toBeUndefined();
  });

  test("uses server dep list over local manifest for dependency resolution", async () => {
    await seedCredentials();
    // Root manifest declares bar-skill as a dependency, but server /deps
    // returns baz-skill instead. The server's answer should be authoritative.
    const rootBuffer = await makeCustomTarball(
      "my-skillset",
      {
        name: "my-skillset",
        version: "1.0.0",
        type: "skillset",
        dependencies: { skills: { "bar-skill": "1.0.0" } },
      },
      { "AGENTS.md": "# root\n" },
    );

    const depTarball = await makeTarballBuffer("baz-skill", "2.0.0", "skill", {
      "SKILL.md": "# baz skill from server\n",
    });

    const fetcher: Fetcher = async (url: string) => {
      if (url.includes("/api/units/skillsets/my-skillset/deps")) {
        return new Response(
          JSON.stringify({
            unit: "skillsets/my-skillset",
            commit: "abc",
            dependencies: [
              {
                path: "skills/baz-skill",
                type: "skill",
                name: "baz-skill",
                relation: "direct",
                floor: "2.0.0",
                version: "2.0.0",
                sha: "xyz",
                state: "published",
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/api/units/skillsets/my-skillset/archive")) {
        return new Response(rootBuffer, { status: 200 });
      }
      if (url.includes("/api/units/skills/baz-skill/archive")) {
        return new Response(depTarball, { status: 200 });
      }
      if (url.includes("/api/units/skillsets/my-skillset")) {
        return new Response(
          JSON.stringify({
            unit: {
              path: "skillsets/my-skillset",
              type: "skillset",
              name: "my-skillset",
              state: "published",
              versions: ["1.0.0"],
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/api/units/skills/baz-skill")) {
        return new Response(
          JSON.stringify({
            unit: {
              path: "skills/baz-skill",
              type: "skill",
              name: "baz-skill",
              state: "published",
              versions: ["2.0.0"],
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ error: { code: "NOT_FOUND" } }), { status: 404 });
    };

    const result = succeeded(await downloadUnit({ spec: "my-skillset" }, tmp.env, fetcher));
    // Server said baz-skill, not bar-skill — server wins
    expect(result.deps).toHaveLength(1);
    expect(result.deps![0]!.name).toBe("baz-skill");
    expect(result.deps![0]!.version).toBe("2.0.0");
  });

  test("skips deps with null type or name from /deps response", async () => {
    await seedCredentials();
    const rootBuffer = await makeCustomTarball("my-skillset", {
      name: "my-skillset",
      version: "1.0.0",
      type: "skillset",
      dependencies: { skills: { "some-skill": "1.0.0" } },
    });

    const fetcher: Fetcher = async (url: string) => {
      if (url.includes("/api/units/skillsets/my-skillset/deps")) {
        return new Response(
          JSON.stringify({
            unit: "skillsets/my-skillset",
            commit: "abc",
            dependencies: [
              {
                path: "orphan",
                type: null,
                name: null,
                relation: "direct",
                version: null,
                sha: null,
                state: null,
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("/api/units/skillsets/my-skillset/archive")) {
        return new Response(rootBuffer, { status: 200 });
      }
      if (url.includes("/api/units/skillsets/my-skillset")) {
        return new Response(
          JSON.stringify({
            unit: {
              path: "skillsets/my-skillset",
              type: "skillset",
              name: "my-skillset",
              state: "published",
              versions: ["1.0.0"],
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ error: { code: "NOT_FOUND" } }), { status: 404 });
    };

    const result = succeeded(await downloadUnit({ spec: "my-skillset" }, tmp.env, fetcher));
    expect(result.deps).toBeUndefined();
  });

  test("graceful degradation when /deps endpoint fails", async () => {
    await seedCredentials();
    const rootBuffer = await makeCustomTarball("my-skillset", {
      name: "my-skillset",
      version: "1.0.0",
      type: "skillset",
      dependencies: { skills: { "bar-skill": "1.0.0" } },
    });

    const fetcher: Fetcher = async (url: string) => {
      if (url.includes("/deps")) {
        return new Response(JSON.stringify({ error: { code: "NOT_FOUND" } }), { status: 404 });
      }
      if (url.includes("/api/units/skillsets/my-skillset/archive")) {
        return new Response(rootBuffer, { status: 200 });
      }
      if (url.includes("/api/units/skillsets/my-skillset")) {
        return new Response(
          JSON.stringify({
            unit: {
              path: "skillsets/my-skillset",
              type: "skillset",
              name: "my-skillset",
              state: "published",
              versions: ["1.0.0"],
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ error: { code: "NOT_FOUND" } }), { status: 404 });
    };

    const result = succeeded(await downloadUnit({ spec: "my-skillset" }, tmp.env, fetcher));
    expect(result.ok).toBe(true);
    expect(result.deps).toBeUndefined();
  });

  test("dep already in cache is materialized without re-downloading", async () => {
    await seedCredentials();
    const depDir = await writeSkillset(tmp, "bar-skill", { version: "1.0.0" });
    await fs.writeFile(path.join(depDir, "SKILL.md"), "# cached skill\n");

    const rootBuffer = await makeCustomTarball("my-skillset", {
      name: "my-skillset",
      version: "1.0.0",
      type: "skillset",
      dependencies: { skills: { "bar-skill": "1.0.0" } },
    });

    const fetcher = makeStubbedFetcher(
      {
        "/api/units/skillsets/my-skillset": unitEnvelope("my-skillset", "skillset", ["1.0.0"]),
        "/api/units/skills/bar-skill": unitEnvelope("bar-skill", "skill", ["1.0.0"]),
      },
      {
        "/api/units/skillsets/my-skillset/archive": rootBuffer,
      },
      {
        "/api/units/skillsets/my-skillset/deps": depsResponse("skillsets/my-skillset", [
          { type: "skill", name: "bar-skill", version: "1.0.0" },
        ]),
      },
    );

    const result = succeeded(await downloadUnit({ spec: "my-skillset" }, tmp.env, fetcher));

    expect(result.deps).toHaveLength(1);
    expect(result.deps![0]!.name).toBe("bar-skill");

    const skillPath = path.join(result.dir, "skills", "bar-skill", "SKILL.md");
    const skillContents = await fs.readFile(skillPath, "utf8");
    expect(skillContents).toBe("# cached skill\n");
  });
});
