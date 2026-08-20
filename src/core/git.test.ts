import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import {
  cloneSparse,
  sparseCheckoutAdd,
  type GitRunner,
} from "./git.js";

let tmpDir: string;

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "nori-git-test-"));
});

afterEach(async () => {
  await fs.rm(tmpDir, { recursive: true, force: true });
});

const recording = (): { calls: Array<{ args: string[]; cwd?: string; env?: NodeJS.ProcessEnv }>; runner: GitRunner } => {
  const calls: Array<{ args: string[]; cwd?: string; env?: NodeJS.ProcessEnv }> = [];
  const runner: GitRunner = async (args, options) => {
    calls.push({ args, cwd: options?.cwd, env: options?.env });
    return { stdout: "", stderr: "" };
  };
  return { calls, runner };
};

const failing = (message: string): GitRunner => {
  return async () => {
    throw new Error(message);
  };
};

describe("cloneSparse", () => {
  test("passes --filter=blob:none --sparse --no-tags to git clone", async () => {
    const { calls, runner } = recording();
    const dest = path.join(tmpDir, "out");

    await cloneSparse({
      repoUrl: "https://github.com/org/repo.git",
      dest,
      paths: ["skillsets/foo"],
      runner,
    });

    const cloneCall = calls.find((c) => c.args.includes("clone"));
    expect(cloneCall).toBeDefined();
    expect(cloneCall!.args).toContain("--filter=blob:none");
    expect(cloneCall!.args).toContain("--sparse");
    expect(cloneCall!.args).toContain("--no-tags");
  });

  test("sets sparse-checkout to the requested paths", async () => {
    const { calls, runner } = recording();
    const dest = path.join(tmpDir, "out");

    await cloneSparse({
      repoUrl: "https://github.com/org/repo.git",
      dest,
      paths: ["skillsets/foo", "skills/bar"],
      runner,
    });

    const sparseCall = calls.find((c) => c.args.includes("sparse-checkout"));
    expect(sparseCall).toBeDefined();
    expect(sparseCall!.args).toContain("skillsets/foo");
    expect(sparseCall!.args).toContain("skills/bar");
  });

  test("sets GIT_TERMINAL_PROMPT=0 to prevent interactive prompts", async () => {
    const { calls, runner } = recording();
    const dest = path.join(tmpDir, "out");

    await cloneSparse({
      repoUrl: "https://github.com/org/repo.git",
      dest,
      paths: ["skillsets/foo"],
      runner,
    });

    const cloneCall = calls.find((c) => c.args.includes("clone"));
    expect(cloneCall!.env).toBeDefined();
    expect(cloneCall!.env!.GIT_TERMINAL_PROMPT).toBe("0");
  });

  test("configures GIT_ASKPASS when a token is provided", async () => {
    const { calls, runner } = recording();
    const dest = path.join(tmpDir, "out");

    await cloneSparse({
      repoUrl: "https://github.com/org/repo.git",
      dest,
      paths: ["skillsets/foo"],
      token: "ghp_test123",
      runner,
    });

    const cloneCall = calls.find((c) => c.args.includes("clone"));
    expect(cloneCall!.env!.GIT_ASKPASS).toBeDefined();
  });

  test("the token never appears in the git args", async () => {
    const { calls, runner } = recording();
    const dest = path.join(tmpDir, "out");

    await cloneSparse({
      repoUrl: "https://github.com/org/repo.git",
      dest,
      paths: ["skillsets/foo"],
      token: "ghp_test123",
      runner,
    });

    for (const call of calls) {
      for (const arg of call.args) {
        expect(arg).not.toContain("ghp_test123");
      }
    }
  });

  test("returns the destination directory on success", async () => {
    const { runner } = recording();
    const dest = path.join(tmpDir, "out");

    const result = await cloneSparse({
      repoUrl: "https://github.com/org/repo.git",
      dest,
      paths: ["skillsets/foo"],
      runner,
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.dest).toBe(dest);
    }
  });

  test("returns a failure result when git clone fails", async () => {
    const runner = failing("fatal: repository not found");
    const dest = path.join(tmpDir, "out");

    const result = await cloneSparse({
      repoUrl: "https://github.com/org/repo.git",
      dest,
      paths: ["skillsets/foo"],
      runner,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("GIT_ERROR");
      expect(result.message).toContain("repository not found");
    }
  });
});

describe("sparseCheckoutAdd", () => {
  test("runs sparse-checkout add with the given paths", async () => {
    const { calls, runner } = recording();

    await sparseCheckoutAdd({
      repoDir: "/some/repo",
      paths: ["skills/baz"],
      runner,
    });

    const sparseCall = calls.find((c) => c.args.includes("sparse-checkout"));
    expect(sparseCall).toBeDefined();
    expect(sparseCall!.args).toContain("add");
    expect(sparseCall!.args).toContain("skills/baz");
    expect(sparseCall!.cwd).toBe("/some/repo");
  });

  test("returns a failure result when sparse-checkout add fails", async () => {
    const runner = failing("fatal: not a git repository");

    const result = await sparseCheckoutAdd({
      repoDir: "/some/repo",
      paths: ["skills/baz"],
      runner,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("GIT_ERROR");
    }
  });
});
