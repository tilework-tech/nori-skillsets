import fs from "node:fs/promises";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { submitUnit, type SubmitResult } from "./submit.js";
import { saveCredentials } from "../core/credentials.js";
import type { GitRunner } from "../core/git.js";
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

const seedCredentials = async (repo?: string): Promise<void> => {
  await saveCredentials(
    { registrar: "https://noriskillsets.dev", token: "tok", ...(repo ? { repo } : {}) },
    tmp.env,
  );
};

/**
 * Reads every file under `dir` recursively as relative-path → contents (utf8).
 */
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

/**
 * A runner that records calls and seeds a bare checkout directory during the clone step.
 * Snapshots the checkout tree at commit time so tests can inspect what was staged.
 */
const makeSeedingRunner = (): {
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
    if (args[0] === "add" && options?.cwd) {
      captured = await snapshotTree(options.cwd);
    }
    return { stdout: "", stderr: "" };
  };
  return { runner, calls, snapshot: () => captured };
};

const failing = (message: string): GitRunner => {
  return async () => {
    throw new Error(message);
  };
};

/**
 * A runner that fails only on a specific git subcommand.
 * For other subcommands, seeds the checkout directory as needed.
 */
const failingOn = (
  subcommand: string,
  message: string,
): { runner: GitRunner; calls: Array<{ args: string[] }> } => {
  const calls: Array<{ args: string[] }> = [];
  const runner: GitRunner = async (args) => {
    calls.push({ args });
    if (args[0] === subcommand) {
      throw new Error(message);
    }
    if (args[0] === "clone") {
      const dest = args[args.length - 1]!;
      await fs.mkdir(dest, { recursive: true });
    }
    return { stdout: "", stderr: "" };
  };
  return { runner, calls };
};

// ---------------------------------------------------------------------------
// Success
// ---------------------------------------------------------------------------

describe("submit success", () => {
  test("returns the branch name on success", async () => {
    await seedCredentials("https://github.com/org/repo.git");
    await writeSkillset(tmp, "my-skillset", {
      instructions: "hello\n",
    });
    const { runner } = makeSeedingRunner();

    const result = succeeded(await submitUnit({ name: "my-skillset" }, tmp.env, runner));

    expect(result.name).toBe("my-skillset");
    expect(result.branch).toBe("nori/my-skillset");
  });

  test("copies nori.json into the repo checkout", async () => {
    await seedCredentials("https://github.com/org/repo.git");
    await writeSkillset(tmp, "my-skillset", {
      instructions: "hello\n",
    });
    const { runner, snapshot } = makeSeedingRunner();

    succeeded(await submitUnit({ name: "my-skillset" }, tmp.env, runner));

    const tree = snapshot();
    const manifest = JSON.parse(tree["skillsets/my-skillset/nori.json"]!);
    expect(manifest.name).toBe("my-skillset");
  });

  test("copies AGENTS.md into the repo checkout", async () => {
    await seedCredentials("https://github.com/org/repo.git");
    await writeSkillset(tmp, "my-skillset", {
      instructions: "my instructions\n",
    });
    const { runner, snapshot } = makeSeedingRunner();

    succeeded(await submitUnit({ name: "my-skillset" }, tmp.env, runner));

    const tree = snapshot();
    expect(tree["skillsets/my-skillset/AGENTS.md"]).toBe("my instructions\n");
  });

  test("copies inlined-skills into the repo checkout", async () => {
    await seedCredentials("https://github.com/org/repo.git");
    await writeSkillset(tmp, "my-skillset", {
      instructions: "hello\n",
      inlinedSkills: { alpha: { "SKILL.md": "skill body\n" } },
    });
    const { runner, snapshot } = makeSeedingRunner();

    succeeded(await submitUnit({ name: "my-skillset" }, tmp.env, runner));

    const tree = snapshot();
    expect(tree["skillsets/my-skillset/inlined-skills/alpha/SKILL.md"]).toBe("skill body\n");
  });

  test("copies commands into the repo checkout", async () => {
    await seedCredentials("https://github.com/org/repo.git");
    await writeSkillset(tmp, "my-skillset", {
      instructions: "hello\n",
      commands: { review: "review body\n" },
    });
    const { runner, snapshot } = makeSeedingRunner();

    succeeded(await submitUnit({ name: "my-skillset" }, tmp.env, runner));

    const tree = snapshot();
    expect(tree["skillsets/my-skillset/commands/review.md"]).toBe("review body\n");
  });

  test("drops materialized skills/ directory (not copied to repo)", async () => {
    await seedCredentials("https://github.com/org/repo.git");
    await writeSkillset(tmp, "my-skillset", {
      instructions: "hello\n",
      skills: { dep: { version: "1.0.0", files: { "SKILL.md": "dep skill\n" } } },
    });
    const { runner, snapshot } = makeSeedingRunner();

    succeeded(await submitUnit({ name: "my-skillset" }, tmp.env, runner));

    const tree = snapshot();
    const skillsPaths = Object.keys(tree).filter((p) =>
      p.startsWith("skillsets/my-skillset/skills/"),
    );
    expect(skillsPaths).toEqual([]);
  });

  test("drops materialized subagents/ directory (not copied to repo)", async () => {
    await seedCredentials("https://github.com/org/repo.git");
    await writeSkillset(tmp, "my-skillset", {
      instructions: "hello\n",
      subagents: { dep: { version: "0.1.0", body: "dep subagent\n" } },
    });
    const { runner, snapshot } = makeSeedingRunner();

    succeeded(await submitUnit({ name: "my-skillset" }, tmp.env, runner));

    const tree = snapshot();
    const subagentPaths = Object.keys(tree).filter((p) =>
      p.startsWith("skillsets/my-skillset/subagents/"),
    );
    expect(subagentPaths).toEqual([]);
  });

  test("runs the correct git sequence: clone, checkout, add+commit, push", async () => {
    await seedCredentials("https://github.com/org/repo.git");
    await writeSkillset(tmp, "my-skillset", {
      instructions: "hello\n",
    });
    const { runner, calls } = makeSeedingRunner();

    succeeded(await submitUnit({ name: "my-skillset" }, tmp.env, runner));

    const subcommands = calls.map((c) => c.args[0]);
    expect(subcommands).toEqual(["clone", "sparse-checkout", "checkout", "add", "commit", "push"]);
  });

  test("creates branch nori/<name>", async () => {
    await seedCredentials("https://github.com/org/repo.git");
    await writeSkillset(tmp, "my-skillset", {
      instructions: "hello\n",
    });
    const { runner, calls } = makeSeedingRunner();

    succeeded(await submitUnit({ name: "my-skillset" }, tmp.env, runner));

    const checkoutCall = calls.find((c) => c.args[0] === "checkout");
    expect(checkoutCall!.args).toEqual(["checkout", "-B", "nori/my-skillset"]);
  });

  test("cleans up temp checkout on success", async () => {
    await seedCredentials("https://github.com/org/repo.git");
    await writeSkillset(tmp, "my-skillset", {
      instructions: "hello\n",
    });
    const cloneDirs: string[] = [];
    const runner: GitRunner = async (args) => {
      if (args[0] === "clone") {
        const dest = args[args.length - 1]!;
        cloneDirs.push(dest);
        await fs.mkdir(dest, { recursive: true });
      }
      return { stdout: "", stderr: "" };
    };

    succeeded(await submitUnit({ name: "my-skillset" }, tmp.env, runner));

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

describe("submit failures", () => {
  test("returns INVALID_NAME for an invalid unit name", async () => {
    await seedCredentials("https://github.com/org/repo.git");

    const result = refused(
      await submitUnit({ name: "INVALID" }, tmp.env, async () => ({ stdout: "", stderr: "" })),
    );

    expect(result.code).toBe("INVALID_NAME");
    expect(result.usage).toBe(true);
  });

  test("returns SKILLSET_NOT_FOUND when the skillset is not in the cache", async () => {
    await seedCredentials("https://github.com/org/repo.git");

    const result = refused(
      await submitUnit({ name: "no-such-skillset" }, tmp.env, async () => ({
        stdout: "",
        stderr: "",
      })),
    );

    expect(result.code).toBe("SKILLSET_NOT_FOUND");
  });

  test("returns SKILLSET_INVALID when the manifest is broken", async () => {
    await seedCredentials("https://github.com/org/repo.git");
    await writeSkillset(tmp, "bad-manifest", {
      rawManifest: "not json",
    });

    const result = refused(
      await submitUnit({ name: "bad-manifest" }, tmp.env, async () => ({ stdout: "", stderr: "" })),
    );

    expect(result.code).toBe("SKILLSET_INVALID");
  });

  test("returns NO_REPO when no repo URL is configured", async () => {
    await saveCredentials({ registrar: "https://noriskillsets.dev", token: "tok" }, tmp.env);
    await writeSkillset(tmp, "my-skillset", { instructions: "hello\n" });

    const result = refused(
      await submitUnit({ name: "my-skillset" }, tmp.env, async () => ({ stdout: "", stderr: "" })),
    );

    expect(result.code).toBe("NO_REPO");
  });

  test("returns GIT_ERROR when git clone fails", async () => {
    await seedCredentials("https://github.com/org/repo.git");
    await writeSkillset(tmp, "my-skillset", { instructions: "hello\n" });
    const runner = failing("fatal: repository not found");

    const result = refused(await submitUnit({ name: "my-skillset" }, tmp.env, runner));

    expect(result.code).toBe("GIT_ERROR");
    expect(result.message).toContain("repository not found");
  });

  test("returns GIT_ERROR when git checkout fails", async () => {
    await seedCredentials("https://github.com/org/repo.git");
    await writeSkillset(tmp, "my-skillset", { instructions: "hello\n" });
    const { runner } = failingOn("checkout", "branch already exists");

    const result = refused(await submitUnit({ name: "my-skillset" }, tmp.env, runner));

    expect(result.code).toBe("GIT_ERROR");
    expect(result.message).toContain("branch already exists");
  });

  test("returns GIT_ERROR when git commit fails", async () => {
    await seedCredentials("https://github.com/org/repo.git");
    await writeSkillset(tmp, "my-skillset", { instructions: "hello\n" });
    const { runner } = failingOn("commit", "nothing to commit");

    const result = refused(await submitUnit({ name: "my-skillset" }, tmp.env, runner));

    expect(result.code).toBe("GIT_ERROR");
    expect(result.message).toContain("nothing to commit");
  });

  test("returns GIT_ERROR when git push fails", async () => {
    await seedCredentials("https://github.com/org/repo.git");
    await writeSkillset(tmp, "my-skillset", { instructions: "hello\n" });
    const { runner } = failingOn("push", "permission denied");

    const result = refused(await submitUnit({ name: "my-skillset" }, tmp.env, runner));

    expect(result.code).toBe("GIT_ERROR");
    expect(result.message).toContain("permission denied");
  });

  test("cleans up temp checkout on failure", async () => {
    await seedCredentials("https://github.com/org/repo.git");
    await writeSkillset(tmp, "my-skillset", { instructions: "hello\n" });
    const cloneDirs: string[] = [];
    const { runner } = failingOn("push", "permission denied");
    const wrappedRunner: GitRunner = async (args, options) => {
      if (args[0] === "clone") {
        cloneDirs.push(args[args.length - 1]!);
      }
      return runner(args, options);
    };

    refused(await submitUnit({ name: "my-skillset" }, tmp.env, wrappedRunner));

    expect(cloneDirs).toHaveLength(1);
    const exists = await fs
      .access(cloneDirs[0]!)
      .then(() => true)
      .catch(() => false);
    expect(exists).toBe(false);
  });
});
