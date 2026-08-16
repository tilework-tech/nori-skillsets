import fs from "node:fs/promises";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { configSet } from "./config.js";
import { addLayer, clearStack, removeLayer, switchStack, type StackResult } from "./stack.js";
import { configPath } from "../core/paths.js";
import { writeSkillset } from "../testing/skillsets.js";
import { makeTmpHome, makeTmpProject, type TmpHome, type TmpProject } from "../testing/tmpHome.js";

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

/** A skillset in the cache whose only content is one skill and one line of instructions. */
const seed = async (name: string): Promise<void> => {
  await writeSkillset(tmp, name, {
    instructions: `${name} instructions\n`,
    inlinedSkills: { [name]: { "SKILL.md": `${name} skill\n` } },
  });
};

describe("switching to a skillset", () => {
  test("replaces whatever was compiled there before", async () => {
    await seed("alpha");
    await seed("beta");
    ok(await switchStack({ root: project.root, names: ["alpha"] }, tmp.env));

    ok(await switchStack({ root: project.root, names: ["beta"] }, tmp.env));

    expect(await exists(".claude/skills/alpha/SKILL.md")).toBe(false);
    expect(await exists(".claude/skills/beta/SKILL.md")).toBe(true);
    expect(await readProject("CLAUDE.md")).not.toContain("alpha instructions");
  });

  test("leaves the previous compile untouched when one name in the new stack is unknown", async () => {
    // A stack is applied as a unit. Compiling the half that resolved would leave the folder in a
    // state the user never asked for and cannot name.
    await seed("alpha");
    ok(await switchStack({ root: project.root, names: ["alpha"] }, tmp.env));

    const result = await switchStack({ root: project.root, names: ["alpha", "nope"] }, tmp.env);

    expect(result.ok).toBe(false);
    expect(await readProject(".claude/skills/alpha/SKILL.md")).toBe("alpha skill\n");
  });
});

describe("switching with no name given", () => {
  test("recompiles the stack the folder already recorded", async () => {
    // Spec §9: clear removes generated files and keeps the manifest, so switch with no args
    // restores. That contract is the only reason clear is safe to run.
    await seed("alpha");
    ok(await switchStack({ root: project.root, names: ["alpha"] }, tmp.env));
    ok(await clearStack({ root: project.root }, tmp.env));

    ok(await switchStack({ root: project.root, names: undefined }, tmp.env));

    expect(await exists(".claude/skills/alpha/SKILL.md")).toBe(true);
  });

  test("says there is nothing to restore in a folder that has never been compiled", async () => {
    const result = await switchStack({ root: project.root, names: undefined }, tmp.env);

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
    ok(await switchStack({ root: project.root, names: ["alpha"] }, tmp.env));

    ok(await addLayer({ root: project.root, name: "beta" }, tmp.env));

    expect(await exists(".claude/skills/alpha/SKILL.md")).toBe(true);
    expect(await exists(".claude/skills/beta/SKILL.md")).toBe(true);
  });

  test("changes nothing when that skillset is already in the stack", async () => {
    // Check-then-act is a race, and an agent that reruns a command should converge rather than
    // accumulate.
    await seed("alpha");
    await seed("beta");
    ok(await switchStack({ root: project.root, names: ["alpha", "beta"] }, tmp.env));

    const result = ok(await addLayer({ root: project.root, name: "alpha" }, tmp.env));

    expect(result.layers).toEqual(["alpha", "beta"]);
  });

  test("works in a folder nothing has been compiled into yet", async () => {
    await seed("alpha");

    ok(await addLayer({ root: project.root, name: "alpha" }, tmp.env));

    expect(await exists(".claude/skills/alpha/SKILL.md")).toBe(true);
  });
});

describe("removing a layer", () => {
  test("takes its files with it and leaves the others alone", async () => {
    await seed("alpha");
    await seed("beta");
    ok(await switchStack({ root: project.root, names: ["alpha", "beta"] }, tmp.env));

    ok(await removeLayer({ root: project.root, name: "alpha" }, tmp.env));

    expect(await exists(".claude/skills/alpha/SKILL.md")).toBe(false);
    expect(await exists(".claude/skills/beta/SKILL.md")).toBe(true);
    expect(await readProject("CLAUDE.md")).not.toContain("alpha instructions");
  });

  test("changes nothing when that skillset was never in the stack", async () => {
    await seed("alpha");
    ok(await switchStack({ root: project.root, names: ["alpha"] }, tmp.env));

    const result = ok(await removeLayer({ root: project.root, name: "beta" }, tmp.env));

    expect(result.layers).toEqual(["alpha"]);
    expect(await exists(".claude/skills/alpha/SKILL.md")).toBe(true);
  });
});

describe("clearing a folder", () => {
  test("removes what was compiled into it while keeping the stack that made it", async () => {
    await seed("alpha");
    ok(await switchStack({ root: project.root, names: ["alpha"] }, tmp.env));

    const result = ok(await clearStack({ root: project.root }, tmp.env));

    expect(await exists(".claude/skills/alpha/SKILL.md")).toBe(false);
    expect(await exists("CLAUDE.md")).toBe(false);
    expect(result.layers).toEqual(["alpha"]);
  });

  test("leaves a skill somebody wrote by hand exactly where it was", async () => {
    // The one thing that must never break: a hand-written skill sitting in .claude/skills survives
    // every switch and every clear, because nori deletes only what its manifest says it wrote.
    await seed("alpha");
    ok(await switchStack({ root: project.root, names: ["alpha"] }, tmp.env));
    await fs.mkdir(path.join(project.root, ".claude", "skills", "mine"), { recursive: true });
    await fs.writeFile(
      path.join(project.root, ".claude", "skills", "mine", "SKILL.md"),
      "mine, not nori's\n",
      "utf8",
    );

    ok(await clearStack({ root: project.root }, tmp.env));

    expect(await readProject(".claude/skills/mine/SKILL.md")).toBe("mine, not nori's\n");
  });

  test("keeps the user's own lines in a file it shares with them", async () => {
    await fs.writeFile(path.join(project.root, "CLAUDE.md"), "my own notes\n", "utf8");
    await seed("alpha");
    ok(await switchStack({ root: project.root, names: ["alpha"] }, tmp.env));

    ok(await clearStack({ root: project.root }, tmp.env));

    expect(await readProject("CLAUDE.md")).toBe("my own notes\n");
  });

  test("forgets the stack too when told to purge", async () => {
    await seed("alpha");
    ok(await switchStack({ root: project.root, names: ["alpha"] }, tmp.env));

    const result = ok(await clearStack({ root: project.root, purge: true }, tmp.env));

    // Reporting the stack it just discarded would tell the caller a `switch` with no name is still
    // available, which is the one thing purge takes away.
    expect(result.layers).toEqual([]);
    expect((await switchStack({ root: project.root, names: undefined }, tmp.env)).ok).toBe(false);
  });

  test("is not an error in a folder that was never compiled into", async () => {
    expect(ok(await clearStack({ root: project.root, purge: true }, tmp.env)).layers).toEqual([]);
  });
});

describe("the agents a compile targets", () => {
  test("come from the setting, not from which directories happen to exist", async () => {
    // Detecting agents by directory presence reads nori's own output. .claude/ existing proves
    // only that somebody compiled here before.
    await seed("alpha");
    await fs.mkdir(path.join(project.root, ".claude"), { recursive: true });
    await configSet({ key: "agents", values: ["cursor"] }, tmp.env);

    ok(await switchStack({ root: project.root, names: ["alpha"] }, tmp.env));

    expect(await exists(".cursor/skills/alpha/SKILL.md")).toBe(true);
    expect(await exists(".claude/skills/alpha/SKILL.md")).toBe(false);
  });

  test("can be overridden for one folder without changing the setting", async () => {
    await seed("alpha");

    ok(await switchStack({ root: project.root, names: ["alpha"], agents: ["codex"] }, tmp.env));

    expect(await exists(".agents/skills/alpha/SKILL.md")).toBe(true);
    expect(await exists(".claude/skills/alpha/SKILL.md")).toBe(false);
    await expect(fs.access(configPath(tmp.env))).rejects.toThrow();
  });

  test("stay overridden for later commands in that folder", async () => {
    // Spec §6.6 records the per-folder override in the manifest, so a later `layer` in the same
    // folder must not silently fall back to the global setting.
    await seed("alpha");
    await seed("beta");
    ok(await switchStack({ root: project.root, names: ["alpha"], agents: ["codex"] }, tmp.env));

    ok(await addLayer({ root: project.root, name: "beta" }, tmp.env));

    expect(await exists(".agents/skills/beta/SKILL.md")).toBe(true);
    expect(await exists(".claude/skills/beta/SKILL.md")).toBe(false);
  });
});

describe("a setting naming an agent this version does not know", () => {
  test("compiles for the rest and says which one it skipped", async () => {
    // A config written by a newer nori is ordinary. Refusing it would make the older client
    // useless in a folder the newer one had touched.
    await seed("alpha");
    await configSet({ key: "agents", values: ["claude"] }, tmp.env);
    await fs.writeFile(
      configPath(tmp.env),
      JSON.stringify({ agents: ["claude", "antigravity"] }),
      "utf8",
    );

    const result = ok(await switchStack({ root: project.root, names: ["alpha"] }, tmp.env));

    expect(await exists(".claude/skills/alpha/SKILL.md")).toBe(true);
    expect(result.notes.join("\n")).toContain("antigravity");
  });
});

describe("compiling a stack the compiler had to resolve, under strict", () => {
  test("refuses and leaves the folder exactly as it was", async () => {
    await writeSkillset(tmp, "org", { inlinedSkills: { quux: { "SKILL.md": "org\n" } } });
    await writeSkillset(tmp, "mine", { inlinedSkills: { quux: { "SKILL.md": "mine\n" } } });

    const result = await switchStack(
      { root: project.root, names: ["org", "mine"], strict: true },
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
    ok(await switchStack({ root: project.root, names: ["alpha"] }, tmp.env));

    const result = await switchStack(
      { root: project.root, names: ["alpha"], agents: ["clade"] as never },
      tmp.env,
    );

    if (result.ok) {
      throw new Error("expected a refusal");
    }
    expect(result.suggestions).toEqual(["claude"]);
    expect(await exists(".claude/skills/alpha/SKILL.md")).toBe(true);
  });

  test("is refused the same way when every target in the setting is one of them", async () => {
    // A setting written by a newer nori. Compiling for the empty remainder would delete rather
    // than degrade, so it is refused — where a setting with one known target left is not.
    await seed("alpha");
    await fs.writeFile(configPath(tmp.env), JSON.stringify({ agents: ["antigravity"] }), "utf8");

    const result = await switchStack({ root: project.root, names: ["alpha"] }, tmp.env);

    if (result.ok) {
      throw new Error("expected a refusal");
    }
    expect(result.code).toBe("NO_AGENTS");
    expect(await exists("CLAUDE.md")).toBe(false);
  });
});

describe("clearing a folder compiled for several targets", () => {
  test("leaves every one of them recorded, so a later switch restores all of it", async () => {
    // `clear` compiles nothing, so it has no use for a target list — but it writes one. Narrowing
    // it here would quietly break the restore contract that makes `clear` safe to run at all.
    await seed("alpha");
    ok(
      await switchStack(
        { root: project.root, names: ["alpha"], agents: ["claude", "cursor"] },
        tmp.env,
      ),
    );

    ok(await clearStack({ root: project.root }, tmp.env));
    ok(await switchStack({ root: project.root, names: undefined }, tmp.env));

    expect(await exists(".claude/skills/alpha/SKILL.md")).toBe(true);
    expect(await exists(".cursor/skills/alpha/SKILL.md")).toBe(true);
  });
});

describe("unlayer in a folder nothing has been compiled into", () => {
  test("leaves it uncompiled rather than recording an empty stack in it", async () => {
    // Manufacturing a manifest here turns "nothing has been compiled here" into "an empty stack
    // was chosen", and the difference is the whole of `switch`'s no-argument behaviour.
    ok(await removeLayer({ root: project.root, name: "alpha" }, tmp.env));

    expect((await switchStack({ root: project.root, names: undefined }, tmp.env)).ok).toBe(false);
  });
});

describe("purging a folder whose manifest cannot be read", () => {
  test("still works, because it is the way out of exactly that state", async () => {
    // Every other verb refuses a manifest it cannot parse, which is right — but if purge refused
    // too, a damaged file would wedge the folder for good with no command able to clear it.
    await seed("alpha");
    ok(await switchStack({ root: project.root, names: ["alpha"] }, tmp.env));
    await fs.writeFile(path.join(project.root, ".nori", "manifest.json"), "{ not json", "utf8");

    const result = ok(await clearStack({ root: project.root, purge: true }, tmp.env));

    expect(result.notes.join("\n")).toContain("manifest");
    expect(await exists(".nori/manifest.json")).toBe(false);
  });
});
