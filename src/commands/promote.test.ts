import fs from "node:fs/promises";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { promoteUnit, type PromoteResult } from "./promote.js";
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

const succeeded = (result: PromoteResult) => {
  if (!result.ok) {
    throw new Error(`expected success, got ${result.code}: ${result.message}`);
  }
  return result;
};

const refused = (result: PromoteResult) => {
  if (result.ok) {
    throw new Error(
      `expected failure, but promoted ${result.name} from ${result.skillset} on ${result.branch}`,
    );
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

const makeSeedingRunner = (
  seed?: Record<string, string>,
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
      if (seed) {
        for (const [rel, content] of Object.entries(seed)) {
          const file = path.join(dest, rel);
          await fs.mkdir(path.dirname(file), { recursive: true });
          await fs.writeFile(file, content, "utf8");
        }
      }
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
// Success — inlined skill
// ---------------------------------------------------------------------------

describe("promote inlined skill", () => {
  test("returns success with branch name and unit type", async () => {
    await seedCredentials("https://github.com/org/repo.git");
    await writeSkillset(tmp, "my-skillset", {
      instructions: "hello\n",
      inlinedSkills: { "my-skill": { "SKILL.md": "skill body\n" } },
    });
    const { runner } = makeSeedingRunner();

    const result = succeeded(
      await promoteUnit({ skillset: "my-skillset", unit: "my-skill" }, tmp.env, runner),
    );

    expect(result.name).toBe("my-skill");
    expect(result.skillset).toBe("my-skillset");
    expect(result.type).toBe("skill");
    expect(result.branch).toBe("nori/promote-my-skillset-my-skill");
  });

  test("copies the skill files to skills/<unit>/ at the repo root", async () => {
    await seedCredentials("https://github.com/org/repo.git");
    await writeSkillset(tmp, "my-skillset", {
      instructions: "hello\n",
      inlinedSkills: { "my-skill": { "SKILL.md": "skill body\n", "extra.md": "more\n" } },
    });
    const { runner, snapshot } = makeSeedingRunner();

    succeeded(await promoteUnit({ skillset: "my-skillset", unit: "my-skill" }, tmp.env, runner));

    const tree = snapshot();
    expect(tree["skills/my-skill/SKILL.md"]).toBe("skill body\n");
    expect(tree["skills/my-skill/extra.md"]).toBe("more\n");
  });

  test("creates a nori.json for the new top-level skill", async () => {
    await seedCredentials("https://github.com/org/repo.git");
    await writeSkillset(tmp, "my-skillset", {
      instructions: "hello\n",
      inlinedSkills: { "my-skill": { "SKILL.md": "skill body\n" } },
    });
    const { runner, snapshot } = makeSeedingRunner();

    succeeded(await promoteUnit({ skillset: "my-skillset", unit: "my-skill" }, tmp.env, runner));

    const tree = snapshot();
    const manifest = JSON.parse(tree["skills/my-skill/nori.json"]!);
    expect(manifest).toEqual({ name: "my-skill", version: "1.0.0", type: "skill" });
  });

  test("updates the skillset nori.json to add the skill as a dependency", async () => {
    await seedCredentials("https://github.com/org/repo.git");
    await writeSkillset(tmp, "my-skillset", {
      instructions: "hello\n",
      inlinedSkills: { "my-skill": { "SKILL.md": "skill body\n" } },
    });
    const { runner, snapshot } = makeSeedingRunner();

    succeeded(await promoteUnit({ skillset: "my-skillset", unit: "my-skill" }, tmp.env, runner));

    const tree = snapshot();
    const manifest = JSON.parse(tree["skillsets/my-skillset/nori.json"]!);
    expect(manifest.dependencies).toEqual({ skills: { "my-skill": "1.0.0" } });
  });

  test("preserves existing dependencies when adding the new one", async () => {
    await seedCredentials("https://github.com/org/repo.git");
    await writeSkillset(tmp, "my-skillset", {
      instructions: "hello\n",
      dependencies: { skills: { "existing-skill": "2.0.0" } },
      inlinedSkills: { "new-skill": { "SKILL.md": "skill body\n" } },
    });
    const { runner, snapshot } = makeSeedingRunner();

    succeeded(await promoteUnit({ skillset: "my-skillset", unit: "new-skill" }, tmp.env, runner));

    const tree = snapshot();
    const manifest = JSON.parse(tree["skillsets/my-skillset/nori.json"]!);
    expect(manifest.dependencies.skills["existing-skill"]).toBe("2.0.0");
    expect(manifest.dependencies.skills["new-skill"]).toBe("1.0.0");
  });

  test("removes the inlined skill directory from the repo copy", async () => {
    await seedCredentials("https://github.com/org/repo.git");
    await writeSkillset(tmp, "my-skillset", {
      instructions: "hello\n",
      inlinedSkills: { "my-skill": { "SKILL.md": "skill body\n" } },
    });
    const { runner, snapshot } = makeSeedingRunner({
      "skillsets/my-skillset/inlined-skills/my-skill/SKILL.md": "old body\n",
    });

    succeeded(await promoteUnit({ skillset: "my-skillset", unit: "my-skill" }, tmp.env, runner));

    const tree = snapshot();
    const inlinedPaths = Object.keys(tree).filter((p) => p.includes("inlined-skills/my-skill/"));
    expect(inlinedPaths).toEqual([]);
  });

  test("runs the correct git sequence", async () => {
    await seedCredentials("https://github.com/org/repo.git");
    await writeSkillset(tmp, "my-skillset", {
      instructions: "hello\n",
      inlinedSkills: { "my-skill": { "SKILL.md": "skill body\n" } },
    });
    const { runner, calls } = makeSeedingRunner();

    succeeded(await promoteUnit({ skillset: "my-skillset", unit: "my-skill" }, tmp.env, runner));

    const subcommands = calls.map((c) => c.args[0]);
    expect(subcommands).toEqual(["clone", "sparse-checkout", "checkout", "add", "commit", "push"]);
  });

  test("sparse-checkout includes both the skillset and the target directory", async () => {
    await seedCredentials("https://github.com/org/repo.git");
    await writeSkillset(tmp, "my-skillset", {
      instructions: "hello\n",
      inlinedSkills: { "my-skill": { "SKILL.md": "skill body\n" } },
    });
    const { runner, calls } = makeSeedingRunner();

    succeeded(await promoteUnit({ skillset: "my-skillset", unit: "my-skill" }, tmp.env, runner));

    const sparseCall = calls.find((c) => c.args[0] === "sparse-checkout");
    expect(sparseCall!.args).toContain("skillsets/my-skillset");
    expect(sparseCall!.args).toContain("skills/my-skill");
  });

  test("branch name includes the skillset to avoid collisions", async () => {
    await seedCredentials("https://github.com/org/repo.git");
    await writeSkillset(tmp, "my-skillset", {
      instructions: "hello\n",
      inlinedSkills: { "my-skill": { "SKILL.md": "skill body\n" } },
    });
    const { runner, calls } = makeSeedingRunner();

    const result = succeeded(
      await promoteUnit({ skillset: "my-skillset", unit: "my-skill" }, tmp.env, runner),
    );

    expect(result.branch).toBe("nori/promote-my-skillset-my-skill");
    const pushCall = calls.find((c) => c.args[0] === "push");
    expect(pushCall!.args).toContain("nori/promote-my-skillset-my-skill");
  });

  test("uses the correct commit message", async () => {
    await seedCredentials("https://github.com/org/repo.git");
    await writeSkillset(tmp, "my-skillset", {
      instructions: "hello\n",
      inlinedSkills: { "my-skill": { "SKILL.md": "skill body\n" } },
    });
    const { runner, calls } = makeSeedingRunner();

    succeeded(await promoteUnit({ skillset: "my-skillset", unit: "my-skill" }, tmp.env, runner));

    const commitCall = calls.find((c) => c.args[0] === "commit");
    expect(commitCall!.args).toContain("Promote my-skill from my-skillset");
  });

  test("cleans up temp checkout on success", async () => {
    await seedCredentials("https://github.com/org/repo.git");
    await writeSkillset(tmp, "my-skillset", {
      instructions: "hello\n",
      inlinedSkills: { "my-skill": { "SKILL.md": "skill body\n" } },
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

    succeeded(await promoteUnit({ skillset: "my-skillset", unit: "my-skill" }, tmp.env, runner));

    expect(cloneDirs).toHaveLength(1);
    const exists = await fs
      .access(cloneDirs[0]!)
      .then(() => true)
      .catch(() => false);
    expect(exists).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Success — inlined subagent
// ---------------------------------------------------------------------------

describe("promote inlined subagent", () => {
  test("promotes a subagent to subagents/<unit>/", async () => {
    await seedCredentials("https://github.com/org/repo.git");
    await writeSkillset(tmp, "my-skillset", {
      instructions: "hello\n",
      inlinedSubagents: { "my-sub": "subagent body\n" },
    });
    const { runner, snapshot } = makeSeedingRunner();

    const result = succeeded(
      await promoteUnit({ skillset: "my-skillset", unit: "my-sub" }, tmp.env, runner),
    );

    expect(result.type).toBe("subagent");
    const tree = snapshot();
    expect(tree["subagents/my-sub/SUBAGENT.md"]).toBe("subagent body\n");
  });

  test("creates nori.json with type subagent", async () => {
    await seedCredentials("https://github.com/org/repo.git");
    await writeSkillset(tmp, "my-skillset", {
      instructions: "hello\n",
      inlinedSubagents: { "my-sub": "subagent body\n" },
    });
    const { runner, snapshot } = makeSeedingRunner();

    succeeded(await promoteUnit({ skillset: "my-skillset", unit: "my-sub" }, tmp.env, runner));

    const tree = snapshot();
    const manifest = JSON.parse(tree["subagents/my-sub/nori.json"]!);
    expect(manifest).toEqual({ name: "my-sub", version: "1.0.0", type: "subagent" });
  });

  test("promotes a subagent when both inlined skills and subagents exist", async () => {
    await seedCredentials("https://github.com/org/repo.git");
    await writeSkillset(tmp, "my-skillset", {
      instructions: "hello\n",
      inlinedSkills: { "my-skill": { "SKILL.md": "skill body\n" } },
      inlinedSubagents: { "my-sub": "subagent body\n" },
    });
    const { runner, snapshot } = makeSeedingRunner();

    const result = succeeded(
      await promoteUnit({ skillset: "my-skillset", unit: "my-sub" }, tmp.env, runner),
    );

    expect(result.type).toBe("subagent");
    const tree = snapshot();
    expect(tree["subagents/my-sub/SUBAGENT.md"]).toBe("subagent body\n");
    const skillPaths = Object.keys(tree).filter((p) => p.startsWith("skills/"));
    expect(skillPaths).toEqual([]);
  });

  test("adds the subagent as a dependency", async () => {
    await seedCredentials("https://github.com/org/repo.git");
    await writeSkillset(tmp, "my-skillset", {
      instructions: "hello\n",
      inlinedSubagents: { "my-sub": "subagent body\n" },
    });
    const { runner, snapshot } = makeSeedingRunner();

    succeeded(await promoteUnit({ skillset: "my-skillset", unit: "my-sub" }, tmp.env, runner));

    const tree = snapshot();
    const manifest = JSON.parse(tree["skillsets/my-skillset/nori.json"]!);
    expect(manifest.dependencies).toEqual({ subagents: { "my-sub": "1.0.0" } });
  });
});

// ---------------------------------------------------------------------------
// Failure modes
// ---------------------------------------------------------------------------

describe("promote failures", () => {
  test("returns INVALID_NAME for an invalid skillset name", async () => {
    await seedCredentials("https://github.com/org/repo.git");

    const result = refused(
      await promoteUnit({ skillset: "INVALID", unit: "my-skill" }, tmp.env, async () => ({
        stdout: "",
        stderr: "",
      })),
    );

    expect(result.code).toBe("INVALID_NAME");
    expect(result.usage).toBe(true);
  });

  test("returns INVALID_NAME for an invalid unit name", async () => {
    await seedCredentials("https://github.com/org/repo.git");

    const result = refused(
      await promoteUnit({ skillset: "my-skillset", unit: "INVALID" }, tmp.env, async () => ({
        stdout: "",
        stderr: "",
      })),
    );

    expect(result.code).toBe("INVALID_NAME");
    expect(result.usage).toBe(true);
  });

  test("returns SKILLSET_NOT_FOUND when the skillset is not in the cache", async () => {
    await seedCredentials("https://github.com/org/repo.git");

    const result = refused(
      await promoteUnit({ skillset: "no-such-skillset", unit: "my-skill" }, tmp.env, async () => ({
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
      await promoteUnit({ skillset: "bad-manifest", unit: "my-skill" }, tmp.env, async () => ({
        stdout: "",
        stderr: "",
      })),
    );

    expect(result.code).toBe("SKILLSET_INVALID");
  });

  test("returns UNIT_NOT_FOUND when the unit is not inlined", async () => {
    await seedCredentials("https://github.com/org/repo.git");
    await writeSkillset(tmp, "my-skillset", {
      instructions: "hello\n",
      inlinedSkills: { alpha: { "SKILL.md": "alpha\n" } },
    });

    const result = refused(
      await promoteUnit({ skillset: "my-skillset", unit: "nonexistent" }, tmp.env, async () => ({
        stdout: "",
        stderr: "",
      })),
    );

    expect(result.code).toBe("UNIT_NOT_FOUND");
    expect(result.message).toContain("nonexistent");
  });

  test("returns UNIT_NOT_FOUND for a materialized dependency (not inlined)", async () => {
    await seedCredentials("https://github.com/org/repo.git");
    await writeSkillset(tmp, "my-skillset", {
      instructions: "hello\n",
      skills: { "dep-skill": { version: "1.0.0", files: { "SKILL.md": "dep\n" } } },
    });

    const result = refused(
      await promoteUnit({ skillset: "my-skillset", unit: "dep-skill" }, tmp.env, async () => ({
        stdout: "",
        stderr: "",
      })),
    );

    expect(result.code).toBe("UNIT_NOT_FOUND");
  });

  test("returns NO_REPO when no repo URL is configured", async () => {
    await saveCredentials({ registrar: "https://noriskillsets.dev", token: "tok" }, tmp.env);
    await writeSkillset(tmp, "my-skillset", {
      instructions: "hello\n",
      inlinedSkills: { "my-skill": { "SKILL.md": "skill body\n" } },
    });

    const result = refused(
      await promoteUnit({ skillset: "my-skillset", unit: "my-skill" }, tmp.env, async () => ({
        stdout: "",
        stderr: "",
      })),
    );

    expect(result.code).toBe("NO_REPO");
  });

  test("returns GIT_ERROR when git clone fails", async () => {
    await seedCredentials("https://github.com/org/repo.git");
    await writeSkillset(tmp, "my-skillset", {
      instructions: "hello\n",
      inlinedSkills: { "my-skill": { "SKILL.md": "skill body\n" } },
    });
    const runner = failing("fatal: repository not found");

    const result = refused(
      await promoteUnit({ skillset: "my-skillset", unit: "my-skill" }, tmp.env, runner),
    );

    expect(result.code).toBe("GIT_ERROR");
    expect(result.message).toContain("repository not found");
  });

  test("returns GIT_ERROR when git checkout fails", async () => {
    await seedCredentials("https://github.com/org/repo.git");
    await writeSkillset(tmp, "my-skillset", {
      instructions: "hello\n",
      inlinedSkills: { "my-skill": { "SKILL.md": "skill body\n" } },
    });
    const { runner } = failingOn("checkout", "could not create branch");

    const result = refused(
      await promoteUnit({ skillset: "my-skillset", unit: "my-skill" }, tmp.env, runner),
    );

    expect(result.code).toBe("GIT_ERROR");
    expect(result.message).toContain("could not create branch");
  });

  test("returns GIT_ERROR when git commit fails", async () => {
    await seedCredentials("https://github.com/org/repo.git");
    await writeSkillset(tmp, "my-skillset", {
      instructions: "hello\n",
      inlinedSkills: { "my-skill": { "SKILL.md": "skill body\n" } },
    });
    const { runner } = failingOn("commit", "nothing to commit");

    const result = refused(
      await promoteUnit({ skillset: "my-skillset", unit: "my-skill" }, tmp.env, runner),
    );

    expect(result.code).toBe("GIT_ERROR");
    expect(result.message).toContain("nothing to commit");
  });

  test("returns GIT_ERROR when git push fails", async () => {
    await seedCredentials("https://github.com/org/repo.git");
    await writeSkillset(tmp, "my-skillset", {
      instructions: "hello\n",
      inlinedSkills: { "my-skill": { "SKILL.md": "skill body\n" } },
    });
    const { runner } = failingOn("push", "permission denied");

    const result = refused(
      await promoteUnit({ skillset: "my-skillset", unit: "my-skill" }, tmp.env, runner),
    );

    expect(result.code).toBe("GIT_ERROR");
    expect(result.message).toContain("permission denied");
  });

  test("cleans up temp checkout on failure", async () => {
    await seedCredentials("https://github.com/org/repo.git");
    await writeSkillset(tmp, "my-skillset", {
      instructions: "hello\n",
      inlinedSkills: { "my-skill": { "SKILL.md": "skill body\n" } },
    });
    const cloneDirs: string[] = [];
    const { runner } = failingOn("push", "permission denied");
    const wrappedRunner: GitRunner = async (args, options) => {
      if (args[0] === "clone") {
        cloneDirs.push(args[args.length - 1]!);
      }
      return runner(args, options);
    };

    refused(
      await promoteUnit({ skillset: "my-skillset", unit: "my-skill" }, tmp.env, wrappedRunner),
    );

    expect(cloneDirs).toHaveLength(1);
    const exists = await fs
      .access(cloneDirs[0]!)
      .then(() => true)
      .catch(() => false);
    expect(exists).toBe(false);
  });
});
