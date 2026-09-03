import fs from "node:fs/promises";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { cloneUnit, type CloneResult } from "./clone.js";
import { saveCredentials } from "../core/credentials.js";
import type { GitRunner } from "../core/git.js";
import type { Fetcher } from "../core/registrar.js";
import { skillsetDir } from "../core/paths.js";
import { makeTmpHome, type TmpHome } from "../testing/tmpHome.js";

let tmp: TmpHome;

beforeEach(async () => {
  tmp = await makeTmpHome();
});

afterEach(async () => {
  await tmp.cleanup();
});

const succeeded = (result: CloneResult) => {
  if (!result.ok) {
    throw new Error(`expected success, got ${result.code}: ${result.message}`);
  }
  return result;
};

const refused = (result: CloneResult) => {
  if (result.ok) {
    throw new Error(`expected failure, but cloned to ${result.dest}`);
  }
  return result;
};

const seedCredentials = async (repo?: string): Promise<void> => {
  await saveCredentials(
    { registrar: "https://noriskillsets.dev", token: "tok", ...(repo ? { repo } : {}) },
    tmp.env,
  );
};

const noriJson = (
  name: string,
  type: string,
  deps?: Record<string, Record<string, string>>,
): string =>
  JSON.stringify({
    name,
    version: "1.0.0",
    type,
    ...(deps ? { dependencies: deps } : {}),
  });

/**
 * Creates a runner that seeds the temp checkout with the given files during the clone step.
 * Files are keyed by their path relative to the checkout root (e.g. "skillsets/foo/nori.json").
 */
const makeSeedingRunner = (
  files: Record<string, string>,
): { runner: GitRunner; calls: Array<{ args: string[] }> } => {
  const calls: Array<{ args: string[] }> = [];
  const runner: GitRunner = async (args) => {
    calls.push({ args });
    if (args[0] === "clone") {
      const dest = args[args.length - 1]!;
      await fs.mkdir(dest, { recursive: true });
      for (const [relative, contents] of Object.entries(files)) {
        const file = path.join(dest, relative);
        await fs.mkdir(path.dirname(file), { recursive: true });
        await fs.writeFile(file, contents, "utf8");
      }
    }
    return { stdout: "", stderr: "" };
  };
  return { runner, calls };
};

const failing = (message: string): GitRunner => {
  return async () => {
    throw new Error(message);
  };
};

// ---------------------------------------------------------------------------
// Success
// ---------------------------------------------------------------------------

describe("clone success", () => {
  test("clones a skillset into the cache directory", async () => {
    await seedCredentials("https://github.com/org/repo.git");
    const { runner } = makeSeedingRunner({
      "skillsets/my-skillset/nori.json": noriJson("my-skillset", "skillset"),
    });

    const result = succeeded(await cloneUnit({ name: "my-skillset" }, tmp.env, runner));

    expect(result.name).toBe("my-skillset");
    expect(result.dest).toBe(skillsetDir("my-skillset", tmp.env));

    const manifest = JSON.parse(await fs.readFile(path.join(result.dest, "nori.json"), "utf8"));
    expect(manifest.name).toBe("my-skillset");
  });

  test("probes skillsets/, skills/, subagents/ to find the unit type", async () => {
    await seedCredentials("https://github.com/org/repo.git");
    const { runner } = makeSeedingRunner({
      "skills/my-skill/nori.json": noriJson("my-skill", "skill"),
    });

    const result = succeeded(await cloneUnit({ name: "my-skill" }, tmp.env, runner));

    expect(result.type).toBe("skill");
  });

  test("includes transitive dependencies in sparse-checkout", async () => {
    await seedCredentials("https://github.com/org/repo.git");
    const calls: Array<{ args: string[] }> = [];
    let checkoutDir: string | undefined;

    const runner: GitRunner = async (args) => {
      calls.push({ args });
      if (args[0] === "clone") {
        checkoutDir = args[args.length - 1]!;
        await fs.mkdir(checkoutDir, { recursive: true });
        const manifest = path.join(checkoutDir, "skillsets", "my-skillset", "nori.json");
        await fs.mkdir(path.dirname(manifest), { recursive: true });
        await fs.writeFile(
          manifest,
          noriJson("my-skillset", "skillset", { skills: { "dep-a": "1.0.0" } }),
        );
      }
      if (args[0] === "sparse-checkout" && args[1] === "add" && checkoutDir) {
        for (const depPath of args.slice(3)) {
          const depManifest = path.join(checkoutDir, depPath, "nori.json");
          await fs.mkdir(path.dirname(depManifest), { recursive: true });
          await fs.writeFile(depManifest, noriJson(path.basename(depPath), "skill"), "utf8");
        }
      }
      return { stdout: "", stderr: "" };
    };

    const result = succeeded(await cloneUnit({ name: "my-skillset" }, tmp.env, runner));

    const sparseAddCall = calls.find(
      (c) => c.args.includes("sparse-checkout") && c.args.includes("add"),
    );
    expect(sparseAddCall).toBeDefined();
    expect(sparseAddCall!.args).toContain("skills/dep-a");
    expect(result.deps).toContain("dep-a");
  });

  test("resolves depth-2 transitive dependencies", async () => {
    await seedCredentials("https://github.com/org/repo.git");
    const calls: Array<{ args: string[] }> = [];
    let checkoutDir: string | undefined;

    const runner: GitRunner = async (args) => {
      calls.push({ args });
      if (args[0] === "clone") {
        checkoutDir = args[args.length - 1]!;
        await fs.mkdir(checkoutDir, { recursive: true });
        const manifest = path.join(checkoutDir, "skillsets", "root", "nori.json");
        await fs.mkdir(path.dirname(manifest), { recursive: true });
        await fs.writeFile(manifest, noriJson("root", "skillset", { skills: { mid: "1.0.0" } }));
      }
      if (args[0] === "sparse-checkout" && args[1] === "add" && checkoutDir) {
        for (const depPath of args.slice(3)) {
          const depName = path.basename(depPath);
          const depManifest = path.join(checkoutDir, depPath, "nori.json");
          await fs.mkdir(path.dirname(depManifest), { recursive: true });
          if (depName === "mid") {
            await fs.writeFile(
              depManifest,
              noriJson("mid", "skill", { subagents: { leaf: "1.0.0" } }),
            );
          } else {
            await fs.writeFile(depManifest, noriJson(depName, "subagent"), "utf8");
          }
        }
      }
      return { stdout: "", stderr: "" };
    };

    const result = succeeded(await cloneUnit({ name: "root" }, tmp.env, runner));

    expect(result.deps).toContain("mid");
    expect(result.deps).toContain("leaf");
  });

  test("cleans up temp checkout on success", async () => {
    await seedCredentials("https://github.com/org/repo.git");
    const cloneDirs: string[] = [];
    const runner: GitRunner = async (args) => {
      if (args[0] === "clone") {
        const dest = args[args.length - 1]!;
        cloneDirs.push(dest);
        await fs.mkdir(dest, { recursive: true });
        const manifest = path.join(dest, "skillsets", "my-skillset", "nori.json");
        await fs.mkdir(path.dirname(manifest), { recursive: true });
        await fs.writeFile(manifest, noriJson("my-skillset", "skillset"));
      }
      return { stdout: "", stderr: "" };
    };

    await cloneUnit({ name: "my-skillset" }, tmp.env, runner);

    expect(cloneDirs).toHaveLength(1);
    const exists = await fs
      .access(cloneDirs[0]!)
      .then(() => true)
      .catch(() => false);
    expect(exists).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Failure modes
// ---------------------------------------------------------------------------

describe("clone failures", () => {
  test("returns NO_REPO when no repo URL is configured", async () => {
    await saveCredentials({ registrar: "https://noriskillsets.dev", token: "tok" }, tmp.env);

    const result = refused(
      await cloneUnit({ name: "my-skillset" }, tmp.env, async () => ({ stdout: "", stderr: "" })),
    );

    expect(result.code).toBe("NO_REPO");
  });

  test("returns INVALID_NAME for an invalid unit name", async () => {
    await seedCredentials("https://github.com/org/repo.git");

    const result = refused(
      await cloneUnit({ name: "INVALID" }, tmp.env, async () => ({ stdout: "", stderr: "" })),
    );

    expect(result.code).toBe("INVALID_NAME");
    expect(result.usage).toBe(true);
  });

  test("returns GIT_ERROR when git clone fails", async () => {
    await seedCredentials("https://github.com/org/repo.git");
    const runner = failing("fatal: repository not found");

    const result = refused(await cloneUnit({ name: "my-skillset" }, tmp.env, runner));

    expect(result.code).toBe("GIT_ERROR");
  });

  test("returns UNIT_NOT_FOUND when the unit directory does not exist in the checkout", async () => {
    await seedCredentials("https://github.com/org/repo.git");
    const runner: GitRunner = async (args) => {
      if (args[0] === "clone") {
        const dest = args[args.length - 1]!;
        await fs.mkdir(dest, { recursive: true });
      }
      return { stdout: "", stderr: "" };
    };

    const result = refused(await cloneUnit({ name: "no-such-unit" }, tmp.env, runner));

    expect(result.code).toBe("UNIT_NOT_FOUND");
  });

  test("cleans up temp checkout on UNIT_NOT_FOUND", async () => {
    await seedCredentials("https://github.com/org/repo.git");
    const cloneDirs: string[] = [];
    const runner: GitRunner = async (args) => {
      if (args[0] === "clone") {
        const dest = args[args.length - 1]!;
        cloneDirs.push(dest);
        await fs.mkdir(dest, { recursive: true });
      }
      return { stdout: "", stderr: "" };
    };

    await cloneUnit({ name: "no-such-unit" }, tmp.env, runner);

    expect(cloneDirs).toHaveLength(1);
    const exists = await fs
      .access(cloneDirs[0]!)
      .then(() => true)
      .catch(() => false);
    expect(exists).toBe(false);
  });

  test("returns DESTINATION_EXISTS when the cache dir already exists", async () => {
    await seedCredentials("https://github.com/org/repo.git");
    const dest = skillsetDir("my-skillset", tmp.env);
    await fs.mkdir(dest, { recursive: true });
    await fs.writeFile(path.join(dest, "nori.json"), noriJson("my-skillset", "skillset"));

    const result = refused(
      await cloneUnit({ name: "my-skillset" }, tmp.env, async () => ({ stdout: "", stderr: "" })),
    );

    expect(result.code).toBe("DESTINATION_EXISTS");
  });

  test("returns GIT_ERROR when sparse-checkout add for deps fails", async () => {
    await seedCredentials("https://github.com/org/repo.git");
    const runner: GitRunner = async (args) => {
      if (args[0] === "clone") {
        const dest = args[args.length - 1]!;
        await fs.mkdir(dest, { recursive: true });
        const manifest = path.join(dest, "skillsets", "my-skillset", "nori.json");
        await fs.mkdir(path.dirname(manifest), { recursive: true });
        await fs.writeFile(
          manifest,
          noriJson("my-skillset", "skillset", { skills: { "dep-a": "1.0.0" } }),
        );
      }
      if (args[0] === "sparse-checkout" && args[1] === "add") {
        throw new Error("sparse-checkout add failed");
      }
      return { stdout: "", stderr: "" };
    };

    const result = refused(await cloneUnit({ name: "my-skillset" }, tmp.env, runner));

    expect(result.code).toBe("GIT_ERROR");
    expect(result.message).toContain("sparse-checkout add failed");
  });
});

// ---------------------------------------------------------------------------
// Repo URL source
// ---------------------------------------------------------------------------

describe("repo URL resolution", () => {
  test("uses NORI_REPO env var over stored credentials", async () => {
    await seedCredentials("https://github.com/org/stored-repo.git");
    const calls: Array<{ args: string[] }> = [];
    const runner: GitRunner = async (args) => {
      calls.push({ args });
      if (args[0] === "clone") {
        const dest = args[args.length - 1]!;
        await fs.mkdir(dest, { recursive: true });
        const manifest = path.join(dest, "skillsets", "my-skillset", "nori.json");
        await fs.mkdir(path.dirname(manifest), { recursive: true });
        await fs.writeFile(manifest, noriJson("my-skillset", "skillset"));
      }
      return { stdout: "", stderr: "" };
    };

    await cloneUnit(
      { name: "my-skillset" },
      { ...tmp.env, NORI_REPO: "https://github.com/org/env-repo.git" },
      runner,
    );

    const cloneCall = calls.find((c) => c.args.includes("clone"));
    expect(cloneCall!.args).toContain("https://github.com/org/env-repo.git");
  });

  test("discovers repo URL from registrar when credentials.repo is not set", async () => {
    await saveCredentials({ registrar: "https://noriskillsets.dev", token: "tok" }, tmp.env);

    const calls: Array<{ args: string[] }> = [];
    const runner: GitRunner = async (args) => {
      calls.push({ args });
      if (args[0] === "clone") {
        const dest = args[args.length - 1]!;
        await fs.mkdir(dest, { recursive: true });
        const manifest = path.join(dest, "skillsets", "my-skillset", "nori.json");
        await fs.mkdir(path.dirname(manifest), { recursive: true });
        await fs.writeFile(manifest, noriJson("my-skillset", "skillset"));
      }
      return { stdout: "", stderr: "" };
    };

    const fetcher: Fetcher = async (url) => {
      if (url.includes("/units/skillsets/my-skillset")) {
        return new Response(
          JSON.stringify({
            unit: {
              path: "skillsets/my-skillset",
              type: "skillset",
              name: "my-skillset",
              state: "published",
              versions: ["1.0.0"],
              clone: { url: "https://github.com/org/discovered-repo.git" },
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ error: { code: "not_found" } }), { status: 404 });
    };

    const result = await cloneUnit({ name: "my-skillset" }, tmp.env, runner, fetcher);
    expect(result.ok).toBe(true);

    const cloneCall = calls.find((c) => c.args.includes("clone"));
    expect(cloneCall).toBeDefined();
    expect(cloneCall!.args).toContain("https://github.com/org/discovered-repo.git");
  });

  test("credentials.repo takes priority over registrar discovery", async () => {
    await seedCredentials("https://github.com/org/stored-repo.git");

    const calls: Array<{ args: string[] }> = [];
    const runner: GitRunner = async (args) => {
      calls.push({ args });
      if (args[0] === "clone") {
        const dest = args[args.length - 1]!;
        await fs.mkdir(dest, { recursive: true });
        const manifest = path.join(dest, "skillsets", "my-skillset", "nori.json");
        await fs.mkdir(path.dirname(manifest), { recursive: true });
        await fs.writeFile(manifest, noriJson("my-skillset", "skillset"));
      }
      return { stdout: "", stderr: "" };
    };

    const fetcherCalls: string[] = [];
    const fetcher: Fetcher = async (url) => {
      fetcherCalls.push(url);
      return new Response(JSON.stringify({ error: { code: "not_found" } }), { status: 404 });
    };

    await cloneUnit({ name: "my-skillset" }, tmp.env, runner, fetcher);

    const cloneCall = calls.find((c) => c.args.includes("clone"));
    expect(cloneCall!.args).toContain("https://github.com/org/stored-repo.git");
    expect(fetcherCalls).toHaveLength(0);
  });

  test("returns NO_REPO when registrar unit has no clone field", async () => {
    await saveCredentials({ registrar: "https://noriskillsets.dev", token: "tok" }, tmp.env);

    const runner: GitRunner = async () => ({ stdout: "", stderr: "" });
    const fetcher: Fetcher = async (url) => {
      if (url.includes("/units/skillsets/my-skillset")) {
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
      return new Response(JSON.stringify({ error: { code: "not_found" } }), { status: 404 });
    };

    const result = refused(await cloneUnit({ name: "my-skillset" }, tmp.env, runner, fetcher));
    expect(result.code).toBe("NO_REPO");
  });

  test("returns NO_REPO when no registrar credentials and no repo", async () => {
    await saveCredentials({}, tmp.env);

    const runner: GitRunner = async () => ({ stdout: "", stderr: "" });
    const result = refused(await cloneUnit({ name: "my-skillset" }, tmp.env, runner));
    expect(result.code).toBe("NO_REPO");
  });
});
