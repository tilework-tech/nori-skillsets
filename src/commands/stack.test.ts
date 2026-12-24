import { applyTestStack } from "../testing/repositorySkillsets.js";
import { makeRepositoryHome as makeTmpHome } from "../testing/repositorySkillsets.js";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { configSet } from "./config.js";
import { addLayer, removeLayer, type StackResult } from "./stack.js";
import { configPath } from "../core/paths.js";
import { writeRepositorySkillset as writeSkillset } from "../testing/repositorySkillsets.js";
import { makeTmpProject, type TmpHome, type TmpProject } from "../testing/tmpHome.js";

let tmp: TmpHome;
let project: TmpProject;

beforeEach(async () => {
  tmp = await makeTmpHome();
  project = await makeTmpProject();
});

afterEach(async () => {
  await tmp.cleanup();
  await project.cleanup();
});

/** Unwraps a stack operation, failing the test with the reason it was refused. */
const ok = (result: StackResult) => {
  if (!result.ok) {
    throw new Error(`expected the stack to change, got ${result.code}: ${result.message}`);
  }
  return result;
};

const exists = async (relative: string): Promise<boolean> =>
  await fs
    .access(path.join(project.root, relative))
    .then(() => true)
    .catch(() => false);

const readProject = (relative: string): Promise<string> =>
  fs.readFile(path.join(project.root, relative), "utf8");

/** Whether git can be run here, for the one test that checks its entries against git itself. */
const gitIsInstalled = (): boolean => spawnSync("git", ["--version"]).status === 0;

/** A skillset in the backing checkout whose only content is one skill and one line of instructions. */
const seed = async (name: string): Promise<void> => {
  await writeSkillset(tmp, name, {
    instructions: `${name} instructions\n`,
    skills: { [name]: { files: { "SKILL.md": `${name} skill\n` } } },
  });
};

describe("applying a complete prepared stack", () => {
  test("replaces whatever was compiled there before", async () => {
    await seed("alpha");
    await seed("beta");
    ok(await applyTestStack({ local: true, root: project.root, names: ["alpha"] }, tmp.env));

    ok(await applyTestStack({ local: true, root: project.root, names: ["beta"] }, tmp.env));

    expect(await exists(".claude/skills/alpha/SKILL.md")).toBe(false);
    expect(await exists(".claude/skills/beta/SKILL.md")).toBe(true);
    expect(await readProject("CLAUDE.md")).not.toContain("alpha instructions");
  });

  test("leaves the previous compile untouched when one name in the new stack is unknown", async () => {
    // A stack is applied as a unit. Compiling the half that resolved would leave the folder in a
    // state the user never asked for and cannot name.
    await seed("alpha");
    ok(await applyTestStack({ local: true, root: project.root, names: ["alpha"] }, tmp.env));

    const result = await applyTestStack(
      { local: true, root: project.root, names: ["alpha", "nope"] },
      tmp.env,
    );

    expect(result.ok).toBe(false);
    expect(await readProject(".claude/skills/alpha/SKILL.md")).toBe("alpha skill\n");
  });
});

describe("a hand-written file whose text happens to match what a skillset carries", () => {
  test("is refused by ordinary layering rather than quietly becoming nori-skillsets'", async () => {
    // Taking ownership of a matching file is a thing `init` does on purpose. If the ordinary
    // compile path did it too, a skill somebody wrote themselves would be adopted by the first
    // layer operation that wanted the same name, and deleted by removal after it.
    await seed("alpha");
    await fs.mkdir(path.join(project.root, ".claude", "skills", "alpha"), { recursive: true });
    await fs.writeFile(
      path.join(project.root, ".claude", "skills", "alpha", "SKILL.md"),
      "alpha skill\n",
      "utf8",
    );

    const result = ok(
      await applyTestStack({ local: true, root: project.root, names: ["alpha"] }, tmp.env),
    );

    expect(result.refusals.map((refusal) => refusal.code)).toEqual(["PATH_UNMANAGED"]);

    ok(await removeLayer({ all: true, root: project.root }, tmp.env));
    expect(await readProject(".claude/skills/alpha/SKILL.md")).toBe("alpha skill\n");
  });
});

describe("refreshing the selected stack", () => {
  test("recompiles the stack the folder already recorded", async () => {
    await seed("alpha");
    ok(await applyTestStack({ local: true, root: project.root, names: ["alpha"] }, tmp.env));
    ok(await applyTestStack({ local: true, root: project.root, names: undefined }, tmp.env));

    expect(await exists(".claude/skills/alpha/SKILL.md")).toBe(true);
  });

  test("says there is nothing to refresh in a folder that has never been compiled", async () => {
    const result = await applyTestStack(
      { local: true, root: project.root, names: undefined },
      tmp.env,
    );

    if (result.ok) {
      throw new Error("expected a refusal");
    }
    expect(result.code).toBe("NO_STACK");
  });
});

describe("layering another skillset on top", () => {
  test("keeps what was already there and adds to it", async () => {
    await seed("alpha");
    await seed("beta");
    ok(await applyTestStack({ local: true, root: project.root, names: ["alpha"] }, tmp.env));

    ok(await addLayer({ local: true, root: project.root, name: "beta" }, tmp.env));

    expect(await exists(".claude/skills/alpha/SKILL.md")).toBe(true);
    expect(await exists(".claude/skills/beta/SKILL.md")).toBe(true);
  });

  test("changes nothing when that skillset is already in the stack", async () => {
    // Check-then-act is a race, and an agent that reruns a command should converge rather than
    // accumulate.
    await seed("alpha");
    await seed("beta");
    ok(
      await applyTestStack({ local: true, root: project.root, names: ["alpha", "beta"] }, tmp.env),
    );

    const result = ok(await addLayer({ local: true, root: project.root, name: "alpha" }, tmp.env));

    expect(result.layers).toEqual(["alpha", "beta"]);
  });

  test("works in a folder nothing has been compiled into yet", async () => {
    await seed("alpha");

    ok(await addLayer({ local: true, root: project.root, name: "alpha" }, tmp.env));

    expect(await exists(".claude/skills/alpha/SKILL.md")).toBe(true);
  });
});

describe("removing a layer", () => {
  test("takes its files with it and leaves the others alone", async () => {
    await seed("alpha");
    await seed("beta");
    ok(
      await applyTestStack({ local: true, root: project.root, names: ["alpha", "beta"] }, tmp.env),
    );

    ok(await removeLayer({ root: project.root, name: "alpha" }, tmp.env));

    expect(await exists(".claude/skills/alpha/SKILL.md")).toBe(false);
    expect(await exists(".claude/skills/beta/SKILL.md")).toBe(true);
    expect(await readProject("CLAUDE.md")).not.toContain("alpha instructions");
  });

  test("changes nothing when that skillset was never in the stack", async () => {
    await seed("alpha");
    ok(await applyTestStack({ local: true, root: project.root, names: ["alpha"] }, tmp.env));

    const result = ok(await removeLayer({ root: project.root, name: "beta" }, tmp.env));

    expect(result.layers).toEqual(["alpha"]);
    expect(await exists(".claude/skills/alpha/SKILL.md")).toBe(true);
  });
});

describe("removing all layers from a folder", () => {
  test("removes owned output and forgets the selected stack", async () => {
    await seed("alpha");
    ok(await applyTestStack({ local: true, root: project.root, names: ["alpha"] }, tmp.env));

    const result = ok(await removeLayer({ all: true, root: project.root }, tmp.env));

    expect(await exists(".claude/skills/alpha/SKILL.md")).toBe(false);
    expect(await exists("CLAUDE.md")).toBe(false);
    expect(result.layers).toEqual([]);
  });

  test("leaves a skill somebody wrote by hand exactly where it was", async () => {
    // The one thing that must never break: a hand-written skill sitting in .claude/skills survives
    // every apply and removal, because nori-skillsets deletes only what its manifest says it wrote.
    await seed("alpha");
    ok(await applyTestStack({ local: true, root: project.root, names: ["alpha"] }, tmp.env));
    await fs.mkdir(path.join(project.root, ".claude", "skills", "mine"), { recursive: true });
    await fs.writeFile(
      path.join(project.root, ".claude", "skills", "mine", "SKILL.md"),
      "mine, not nori-skillsets'\n",
      "utf8",
    );

    ok(await removeLayer({ all: true, root: project.root }, tmp.env));

    expect(await readProject(".claude/skills/mine/SKILL.md")).toBe("mine, not nori-skillsets'\n");
  });

  test("keeps the user's own lines in a file it shares with them", async () => {
    await fs.writeFile(path.join(project.root, "CLAUDE.md"), "my own notes\n", "utf8");
    await seed("alpha");
    ok(await applyTestStack({ local: true, root: project.root, names: ["alpha"] }, tmp.env));

    ok(await removeLayer({ all: true, root: project.root }, tmp.env));

    expect(await readProject("CLAUDE.md")).toBe("my own notes\n");
  });

  test("forgets selections when all layers are removed", async () => {
    await seed("alpha");
    ok(await applyTestStack({ local: true, root: project.root, names: ["alpha"] }, tmp.env));

    const result = ok(await removeLayer({ all: true, root: project.root }, tmp.env));

    expect(result.layers).toEqual([]);
    expect(
      (await applyTestStack({ local: true, root: project.root, names: undefined }, tmp.env)).ok,
    ).toBe(false);
  });

  test("is not an error in a folder that was never compiled into", async () => {
    expect(ok(await removeLayer({ all: true, root: project.root }, tmp.env)).layers).toEqual([]);
  });
});

describe("the agents a compile targets", () => {
  test("come from the setting, not from which directories happen to exist", async () => {
    // Detecting agents by directory presence reads nori-skillsets' own output. .claude/ existing proves
    // only that somebody compiled here before.
    await seed("alpha");
    await fs.mkdir(path.join(project.root, ".claude"), { recursive: true });
    await configSet({ key: "agents", values: ["cursor"] }, tmp.env);

    ok(await applyTestStack({ local: true, root: project.root, names: ["alpha"] }, tmp.env));

    expect(await exists(".cursor/skills/alpha/SKILL.md")).toBe(true);
    expect(await exists(".claude/skills/alpha/SKILL.md")).toBe(false);
  });

  test("can be overridden for one folder without changing the setting", async () => {
    await seed("alpha");

    ok(
      await applyTestStack(
        { local: true, root: project.root, names: ["alpha"], agents: ["codex"] },
        tmp.env,
      ),
    );

    expect(await exists(".agents/skills/alpha/SKILL.md")).toBe(true);
    expect(await exists(".claude/skills/alpha/SKILL.md")).toBe(false);
    expect(JSON.parse(await fs.readFile(configPath(tmp.env), "utf8")).agents).toBeUndefined();
  });

  test("stay overridden for later commands in that folder", async () => {
    // Spec §6.6 records the per-folder override in the manifest, so a later `layer` in the same
    // folder must not silently fall back to the global setting.
    await seed("alpha");
    await seed("beta");
    ok(
      await applyTestStack(
        { local: true, root: project.root, names: ["alpha"], agents: ["codex"] },
        tmp.env,
      ),
    );

    ok(await addLayer({ local: true, root: project.root, name: "beta" }, tmp.env));

    expect(await exists(".agents/skills/beta/SKILL.md")).toBe(true);
    expect(await exists(".claude/skills/beta/SKILL.md")).toBe(false);
  });
});

describe("a setting naming an agent this version does not know", () => {
  test("compiles for the rest and says which one it skipped", async () => {
    // A config written by a newer nori-skillsets is ordinary. Refusing it would make the older client
    // useless in a folder the newer one had touched.
    await seed("alpha");
    await configSet({ key: "agents", values: ["claude"] }, tmp.env);
    await fs.writeFile(
      configPath(tmp.env),
      JSON.stringify({
        agents: ["claude", "not-a-real-agent"],
        repository: [tmp.env.NORI_TEST_REPOSITORY],
      }),
      "utf8",
    );

    const result = ok(
      await applyTestStack({ local: true, root: project.root, names: ["alpha"] }, tmp.env),
    );

    expect(await exists(".claude/skills/alpha/SKILL.md")).toBe(true);
    expect(result.notes.join("\n")).toContain("not-a-real-agent");
  });
});

describe("compiling a stack the compiler had to resolve, under strict", () => {
  test("refuses and leaves the folder exactly as it was", async () => {
    await writeSkillset(tmp, "org", { skills: { quux: { files: { "SKILL.md": "org\n" } } } });
    await writeSkillset(tmp, "mine", { skills: { quux: { files: { "SKILL.md": "mine\n" } } } });

    const result = await applyTestStack(
      { local: true, root: project.root, names: ["org", "mine"], strict: true },
      tmp.env,
    );

    if (result.ok) {
      throw new Error("expected a refusal");
    }
    expect(result.code).toBe("STRICT_CONFLICT");
    expect(await exists(".claude/skills/quux/SKILL.md")).toBe(false);
  });
});

describe("a target name this version does not know, asked for explicitly", () => {
  test("is refused before anything is compiled, rather than compiling for nothing", async () => {
    // Filtering an explicit request down to an empty target list and carrying on means one typo
    // deletes every compiled file in the folder and reports success. "You named targets, none of
    // which exist" is not the same statement as "compile for no targets".
    await seed("alpha");
    ok(await applyTestStack({ local: true, root: project.root, names: ["alpha"] }, tmp.env));

    const result = await applyTestStack(
      { local: true, root: project.root, names: ["alpha"], agents: ["clade"] as never },
      tmp.env,
    );

    if (result.ok) {
      throw new Error("expected a refusal");
    }
    expect(result.suggestions).toEqual(["claude"]);
    expect(await exists(".claude/skills/alpha/SKILL.md")).toBe(true);
  });

  test("is refused the same way when every target in the setting is one of them", async () => {
    // A setting written by a newer nori-skillsets. Compiling for the empty remainder would delete rather
    // than degrade, so it is refused — where a setting with one known target left is not.
    await seed("alpha");
    await fs.writeFile(
      configPath(tmp.env),
      JSON.stringify({ agents: ["not-a-real-agent"] }),
      "utf8",
    );

    const result = await applyTestStack(
      { local: true, root: project.root, names: ["alpha"] },
      tmp.env,
    );

    if (result.ok) {
      throw new Error("expected a refusal");
    }
    expect(result.code).toBe("NO_AGENTS");
    expect(await exists("CLAUDE.md")).toBe(false);
  });
});

describe("removing all layers from a folder compiled for several targets", () => {
  test("preserves target choices when explicitly adding a layer again", async () => {
    await seed("alpha");
    ok(
      await applyTestStack(
        { local: true, root: project.root, names: ["alpha"], agents: ["claude", "cursor"] },
        tmp.env,
      ),
    );

    ok(await removeLayer({ all: true, root: project.root }, tmp.env));
    ok(await applyTestStack({ local: true, root: project.root, names: ["alpha"] }, tmp.env));

    expect(await exists(".claude/skills/alpha/SKILL.md")).toBe(true);
    expect(await exists(".cursor/skills/alpha/SKILL.md")).toBe(true);
  });
});

describe("unlayer in a folder nothing has been compiled into", () => {
  test("leaves it uncompiled rather than recording an empty stack in it", async () => {
    ok(await removeLayer({ root: project.root, name: "alpha" }, tmp.env));

    expect(
      (await applyTestStack({ local: true, root: project.root, names: undefined }, tmp.env)).ok,
    ).toBe(false);
  });
});

describe("removal with unreadable ownership", () => {
  test("refuses without deleting state or generated files", async () => {
    await seed("alpha");
    ok(await applyTestStack({ local: true, root: project.root, names: ["alpha"] }, tmp.env));
    await fs.writeFile(path.join(project.root, ".nori", "manifest.json"), "{ not json");
    const result = await removeLayer({ all: true, root: project.root }, tmp.env);
    expect(result.ok).toBe(false);
    expect(await readProject(".nori/manifest.json")).toBe("{ not json");
    expect(await readProject(".claude/skills/alpha/SKILL.md")).toBe("alpha skill\n");
  });
});

describe("ignoring the compiled output", () => {
  /** Makes the project look like a repository, which is what the ignore block is gated on. */
  const asGitWorkTree = async (): Promise<void> => {
    await fs.mkdir(path.join(project.root, ".git"));
  };

  /** A skillset carrying two owned files, so "every file" is a claim a test can actually check. */
  const seedTwo = async (name: string): Promise<void> => {
    await writeSkillset(tmp, name, {
      instructions: `${name} instructions\n`,
      skills: { [name]: { files: { "SKILL.md": `${name} skill\n` } } },
      commands: { [`${name}-hello`]: `say hello\n` },
    });
  };

  /** The lines nori-skillsets put in the ignore file, without the user's own or the sentinels. */
  const entries = async (): Promise<Array<string>> =>
    (await readProject(".gitignore")).split("\n").filter((line) => line.startsWith("/"));

  test("adds every file it wrote, not just the first", async () => {
    await asGitWorkTree();
    await seedTwo("alpha");

    ok(await applyTestStack({ local: true, root: project.root, names: ["alpha"] }, tmp.env));

    expect(await entries()).toEqual([
      "/.claude/commands/alpha-hello.md",
      "/.claude/skills/alpha/SKILL.md",
      "/.claude/skills/nori-skillsets/SKILL.md",
    ]);
  });

  test("never ignores a file it only holds a block in", async () => {
    // Spec §6.3 gives nori-skillsets one delimited region inside an instruction file and leaves the rest to
    // the user. Ignoring the whole file because nori-skillsets writes part of it would take the user's own
    // text out of their repository. Both instruction files exist here, one per target.
    await asGitWorkTree();
    await seed("alpha");

    ok(
      await applyTestStack(
        { local: true, root: project.root, names: ["alpha"], agents: ["claude", "codex"] },
        tmp.env,
      ),
    );

    expect(await readProject("CLAUDE.md")).toContain("alpha instructions");
    expect(await readProject("AGENTS.md")).toContain("alpha instructions");
    const ignored = await entries();
    expect(ignored).toContain("/.claude/skills/alpha/SKILL.md");
    expect(ignored).not.toContain("/CLAUDE.md");
    expect(ignored).not.toContain("/AGENTS.md");
    expect(ignored).not.toContain("/.gitignore");
  });

  test("never ignores a whole directory, which would bury a skill the user wrote by hand", async () => {
    // git cannot re-include anything under an excluded directory, so `/.claude/skills/` would make
    // a hand-written skill in there permanently uncommittable — verified against git 2.43.0.
    await asGitWorkTree();
    await seedTwo("alpha");

    ok(await applyTestStack({ local: true, root: project.root, names: ["alpha"] }, tmp.env));

    const ignored = await entries();
    expect(ignored).toEqual([
      "/.claude/commands/alpha-hello.md",
      "/.claude/skills/alpha/SKILL.md",
      "/.claude/skills/nori-skillsets/SKILL.md",
    ]);
    expect(ignored.filter((line) => line.endsWith("/"))).toEqual([]);
  });

  test("never ignores its own state directory, which ignores itself from the inside", async () => {
    await asGitWorkTree();
    await seed("alpha");

    ok(await applyTestStack({ local: true, root: project.root, names: ["alpha"] }, tmp.env));

    expect(await readProject(".nori/.gitignore")).toBe("*\n");
    expect(await readProject(".gitignore")).not.toContain(".nori");
  });

  test("leaves the lines the user already had exactly where they were", async () => {
    await asGitWorkTree();
    await fs.writeFile(path.join(project.root, ".gitignore"), "node_modules/\n*.log\n", "utf8");
    await seed("alpha");

    ok(await applyTestStack({ local: true, root: project.root, names: ["alpha"] }, tmp.env));

    const ignored = await readProject(".gitignore");
    expect(ignored).toContain("/.claude/skills/alpha/SKILL.md");
    expect(ignored).toMatch(/^node_modules\/\n\*\.log\n/);
  });

  test("writes the same bytes when the same stack is compiled again", async () => {
    // Every surveyed tool that appends to .gitignore accumulated duplicates across runs. The
    // second compile has to converge, not grow.
    await asGitWorkTree();
    await seedTwo("alpha");
    ok(await applyTestStack({ local: true, root: project.root, names: ["alpha"] }, tmp.env));
    const first = await readProject(".gitignore");
    expect(first).toContain("/.claude/skills/alpha/SKILL.md");

    ok(await applyTestStack({ local: true, root: project.root, names: ["alpha"] }, tmp.env));

    expect(await readProject(".gitignore")).toBe(first);
  });

  test("stops ignoring what a layer removed from the stack was contributing", async () => {
    await asGitWorkTree();
    await seed("alpha");
    await seed("beta");
    ok(
      await applyTestStack({ local: true, root: project.root, names: ["alpha", "beta"] }, tmp.env),
    );

    ok(await removeLayer({ root: project.root, name: "alpha" }, tmp.env));

    expect(await entries()).toEqual([
      "/.claude/skills/beta/SKILL.md",
      "/.claude/skills/nori-skillsets/SKILL.md",
    ]);
  });

  test("takes its entries back out when all layers are removed", async () => {
    await asGitWorkTree();
    await fs.writeFile(path.join(project.root, ".gitignore"), "node_modules/\n", "utf8");
    await seed("alpha");
    ok(await applyTestStack({ local: true, root: project.root, names: ["alpha"] }, tmp.env));
    expect(await readProject(".gitignore")).toContain("/.claude/skills/alpha/SKILL.md");

    ok(await removeLayer({ all: true, root: project.root }, tmp.env));

    expect(await readProject(".gitignore")).toBe("node_modules/\n");
  });

  test("removes a .gitignore it created once there is nothing left to ignore", async () => {
    await asGitWorkTree();
    await seed("alpha");
    ok(await applyTestStack({ local: true, root: project.root, names: ["alpha"] }, tmp.env));
    expect(await readProject(".gitignore")).toContain("/.claude/skills/alpha/SKILL.md");

    ok(await removeLayer({ all: true, root: project.root }, tmp.env));

    expect(await exists(".gitignore")).toBe(false);
  });

  test("writes none at all for a compile that ends up owning no files", async () => {
    // A compile that owns nothing produces one managed block and nothing else, so there is nothing
    // to ignore and no empty block to leave behind. Since nori-skillsets began contributing a meta-skill of
    // its own, the only way to reach that state is a build whose bundled asset did not ship — which
    // is exactly when a stray empty ignore block would be most confusing.
    await asGitWorkTree();
    await writeSkillset(tmp, "wordsonly", { instructions: "just words\n" });

    ok(
      await applyTestStack(
        { local: true, root: project.root, names: ["wordsonly"] },
        { ...tmp.env, NORI_META_SKILL_DIR: path.join(project.root, "nowhere") },
      ),
    );

    expect(await readProject("CLAUDE.md")).toContain("just words");
    expect(await exists(".gitignore")).toBe(false);
  });

  test("writes no .gitignore at all when the folder is not under git", async () => {
    await seed("alpha");

    const result = ok(
      await applyTestStack({ local: true, root: project.root, names: ["alpha"] }, tmp.env),
    );

    expect(await exists(".claude/skills/alpha/SKILL.md")).toBe(true);
    expect(await exists(".gitignore")).toBe(false);
    expect(result.notes.join("\n")).toContain("git");
  });

  test.skipIf(!gitIsInstalled())(
    "writes entries git really reads as naming those files and no others",
    async () => {
      // The only test here that can catch a wrong escape: every other one asserts nori-skillsets' chosen
      // encoding against itself. An unescaped `a[1]` is a bracket expression, so git would leave
      // the compiled file tracked and silently ignore a hand-written `a1` instead.
      execFileSync("git", ["init", "-q", project.root]);
      await writeSkillset(tmp, "alpha", {
        skills: {
          "a[1]": { files: { "SKILL.md": "bracketed\n" } },
          plain: { files: { "SKILL.md": "plain\n" } },
        },
      });
      ok(await applyTestStack({ local: true, root: project.root, names: ["alpha"] }, tmp.env));
      await fs.mkdir(path.join(project.root, ".claude", "skills", "a1"), { recursive: true });
      await fs.writeFile(
        path.join(project.root, ".claude", "skills", "a1", "SKILL.md"),
        "mine\n",
        "utf8",
      );

      const ignoredByGit = (relative: string): boolean => {
        const outcome = spawnSync("git", ["check-ignore", "-q", "--", relative], {
          cwd: project.root,
        });
        return outcome.status === 0;
      };

      expect(ignoredByGit(".claude/skills/a[1]/SKILL.md")).toBe(true);
      expect(ignoredByGit(".claude/skills/plain/SKILL.md")).toBe(true);
      expect(ignoredByGit(".claude/skills/a1/SKILL.md")).toBe(false);
    },
  );
});

describe("the meta-skill nori-skillsets compiles in alongside the stack", () => {
  const META = ".claude/skills/nori-skillsets/SKILL.md";

  test("goes away again when all layers are removed", async () => {
    // Removing the selected stack also removes the bundled output it owns.
    await seed("alpha");
    ok(await applyTestStack({ local: true, root: project.root, names: ["alpha"] }, tmp.env));
    expect(await exists(META)).toBe(true);

    ok(await removeLayer({ all: true, root: project.root }, tmp.env));

    expect(await exists(META)).toBe(false);
  });

  test("goes away when the last layer is taken off the stack", async () => {
    // It is present exactly while nori-skillsets is managing the folder, so an empty stack takes it with it
    // rather than leaving one orphaned file behind claiming nori-skillsets is still in charge here.
    await seed("alpha");
    ok(await applyTestStack({ local: true, root: project.root, names: ["alpha"] }, tmp.env));
    expect(await exists(META)).toBe(true);

    ok(await removeLayer({ root: project.root, name: "alpha" }, tmp.env));

    expect(await exists(META)).toBe(false);
  });

  test("is left alone by a recompile that changed nothing", async () => {
    // A generated skill that rewrote itself on every run would put a diff in front of the user each
    // time — the regression Claude Code's own bundled skill shipped before v2.1.205.
    await seed("alpha");
    ok(await applyTestStack({ local: true, root: project.root, names: ["alpha"] }, tmp.env));

    const again = ok(
      await applyTestStack({ local: true, root: project.root, names: ["alpha"] }, tmp.env),
    );

    expect(again.unchanged).toContain(META);
    expect(again.written).toEqual([]);
  });

  test("is refused rather than clobbered once somebody has edited it", async () => {
    // §6.4 is about every file nori-skillsets wrote, and agents edit `.claude/skills/**` constantly. The
    // built-in is no more exempt than a skill a user chose.
    await seed("alpha");
    ok(await applyTestStack({ local: true, root: project.root, names: ["alpha"] }, tmp.env));
    await fs.writeFile(path.join(project.root, META), "I rewrote this\n", "utf8");

    const result = ok(
      await applyTestStack({ local: true, root: project.root, names: ["alpha"] }, tmp.env),
    );

    expect(result.refusals.map((refusal) => [refusal.path, refusal.code])).toContainEqual([
      META,
      "PATH_MODIFIED",
    ]);
    expect(await readProject(META)).toBe("I rewrote this\n");
    // The remedy every other refusal gives — promote the change into that layer — is a dead end
    // here: the source checkout does not contain the bundled layer. Its refusal must give an
    // action that the user can perform.
    const message = result.refusals.find((refusal) => refusal.path === META)?.message ?? "";
    expect(message).not.toContain('the "nori" layer');
    expect(message).toMatch(/discard the edit/i);
  });

  test("is ignored by git along with everything else nori-skillsets owns outright", async () => {
    // A skillset carrying only instructions used to own no files at all, so this is also the case
    // that shows nori-skillsets now always owns one.
    await fs.mkdir(path.join(project.root, ".git"));
    await writeSkillset(tmp, "wordsonly", { instructions: "just words\n" });

    ok(await applyTestStack({ local: true, root: project.root, names: ["wordsonly"] }, tmp.env));

    expect(await readProject(".gitignore")).toContain(`/${META}`);
  });
});

describe("a compile whose bundled meta-skill did not ship", () => {
  test("still compiles the stack, and says what it could not find", async () => {
    // Principle 7. A packaging defect must degrade the compile it affects rather than wedge every
    // folder on the machine, and the reader has to be told rather than left with a missing skill.
    const missing = path.join(project.root, "nowhere");
    await seed("alpha");

    const result = ok(
      await applyTestStack(
        { local: true, root: project.root, names: ["alpha"] },
        { ...tmp.env, NORI_META_SKILL_DIR: missing },
      ),
    );

    expect(await exists(".claude/skills/alpha/SKILL.md")).toBe(true);
    expect(await exists(".claude/skills/nori-skillsets/SKILL.md")).toBe(false);
    expect(result.notes.join("\n")).toContain(missing);
  });

  test("takes the new body when a later version of the CLI ships a different one", async () => {
    // The upgrade path: nori-skillsets wrote the file, nobody has touched it, so a changed asset is an
    // update rather than a conflict.
    const bundled = path.join(project.root, "bundled");
    const entry = path.join(bundled, "SKILL.md");
    await fs.mkdir(bundled, { recursive: true });
    await fs.writeFile(entry, "first edition\n", "utf8");
    const env = { ...tmp.env, NORI_META_SKILL_DIR: bundled };
    await seed("alpha");
    ok(await applyTestStack({ local: true, root: project.root, names: ["alpha"] }, env));
    expect(await readProject(".claude/skills/nori-skillsets/SKILL.md")).toBe("first edition\n");

    await fs.writeFile(entry, "second edition\n", "utf8");
    const result = ok(
      await applyTestStack({ local: true, root: project.root, names: ["alpha"] }, env),
    );

    expect(result.written).toContain(".claude/skills/nori-skillsets/SKILL.md");
    expect(await readProject(".claude/skills/nori-skillsets/SKILL.md")).toBe("second edition\n");
  });
});

describe("a repository source named after the built-in layer", () => {
  test("cannot be layered, and is told the name belongs to nori-skillsets", async () => {
    // Reachable from an older client, or by hand. The message has to name the conflict and offer
    // the action, rather than report an internal duplicate-layer condition.
    await writeSkillset(tmp, "nori", { instructions: "mine\n" });

    const result = await applyTestStack(
      { local: true, root: project.root, names: ["nori"] },
      tmp.env,
    );

    if (result.ok) {
      throw new Error("expected a refusal");
    }
    expect(result.code).toBe("INVALID_NAME");
    expect(result.message).toMatch(/reserved|built-in/i);
    expect(await exists(".nori/manifest.json")).toBe(false);
  });
});
