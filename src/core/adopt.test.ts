import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { readProjectConfig, type ProjectConfig } from "./adopt.js";
import { findAgent, type AgentName, type AgentTarget } from "./agents.js";
import { writeProjectFiles } from "../testing/projects.js";
import { makeTmpProject, type TmpProject } from "../testing/tmpHome.js";

let project: TmpProject;

beforeEach(async () => {
  project = await makeTmpProject();
});

afterEach(async () => {
  await project.cleanup();
});

const targetsFor = (...names: Array<AgentName>): Array<AgentTarget> =>
  names.map((name) => findAgent(name) as AgentTarget);

/** Reads a project for the named agents, treating nothing as already owned unless asked. */
const adopt = async (agents: Array<AgentName>, owned: Array<string> = []): Promise<ProjectConfig> =>
  readProjectConfig({
    root: project.root,
    targets: targetsFor(...agents),
    owned: new Set(owned),
  });

/** The contents of one file a unit ships, or undefined when it does not ship it. */
const fileIn = (
  units: ProjectConfig["skills"],
  unit: string,
  relative: string,
): string | undefined =>
  units.find((one) => one.name === unit)?.files.find((file) => file.relative === relative)
    ?.contents;

describe("reading the agent configuration a folder already has", () => {
  test("reports a subagent filed in a subdirectory rather than adopting it", async () => {
    // Claude Code scans `.claude/agents/` recursively, so one of these is real and a one-level
    // readdir would not even see it. But the compiled layout is flat — a unit named `reviewer`
    // compiles to `agents/reviewer.md` — so adopting it would write a second copy beside the
    // original rather than taking the original over, and the agent would then read it twice.
    await writeProjectFiles(project.root, {
      ".claude/agents/team/reviewer.md": "review carefully\n",
    });

    const config = await adopt(["claude"]);

    expect(config.subagents).toEqual([]);
    expect(config.problems.join("\n")).toContain("team/reviewer.md");
  });

  test("takes a subagent that sits directly in the agents directory", async () => {
    await writeProjectFiles(project.root, { ".claude/agents/reviewer.md": "review carefully\n" });

    const config = await adopt(["claude"]);

    expect(config.subagents.map((one) => one.name)).toEqual(["reviewer"]);
  });

  test("skips a skill directory that has no SKILL.md, and says which one", async () => {
    await writeProjectFiles(project.root, { ".claude/skills/alpha/notes.md": "notes\n" });

    const config = await adopt(["claude"]);

    expect(config.skills).toEqual([]);
    expect(config.problems.join("\n")).toContain("alpha");
  });

  test("reads only the locations the named agents use, not every location it knows", async () => {
    // Spec §6.6 forbids deciding which agents are in play from which directories exist. Adopting
    // for claude alone must not pick up cursor's tree just because somebody left one there.
    await writeProjectFiles(project.root, {
      ".claude/skills/alpha/SKILL.md": "# alpha\n",
      ".cursor/skills/beta/SKILL.md": "# beta\n",
    });

    const config = await adopt(["claude"]);

    expect(config.skills.map((skill) => skill.name)).toEqual(["alpha"]);
  });
});

describe("the same content sitting in two agents' directories", () => {
  test("is one skill and no complaint when the copies are identical", async () => {
    // This is the ordinary state of a folder that was compiled for two agents, because nori-skillsets wrote
    // both copies. Reporting it as a conflict would put a warning on the common case.
    await writeProjectFiles(project.root, {
      ".claude/skills/alpha/SKILL.md": "# alpha\n",
      ".cursor/skills/alpha/SKILL.md": "# alpha\n",
    });

    const config = await adopt(["claude", "cursor"]);

    expect(config.skills.map((skill) => skill.name)).toEqual(["alpha"]);
    expect(config.problems).toEqual([]);
  });

  test("treats two names differing only in case as the same skill", async () => {
    // They cannot coexist on macOS or Windows, so a cache entry holding both is one that breaks
    // the moment it is copied to either. Choosing here is what keeps the skillset portable.
    await writeProjectFiles(project.root, {
      ".claude/skills/Alpha/SKILL.md": "from claude\n",
      ".cursor/skills/alpha/SKILL.md": "from cursor\n",
    });

    const config = await adopt(["claude", "cursor"]);

    // Which one survives has to be pinned, not left to whichever the map happened to hold: the
    // first configured target wins here as it does for any other collision.
    expect(config.skills.map((skill) => skill.name)).toEqual(["Alpha"]);
    expect(fileIn(config.skills, "Alpha", "SKILL.md")).toBe("from claude\n");
    expect(config.problems.join("\n")).toContain(".cursor/skills/alpha");
  });

  test("names the unit that lost, not just the directory it was in", async () => {
    // Two names that differ only in case can collide inside ONE directory, where naming the
    // directory tells the reader nothing: "differs between .claude/skills and .claude/skills".
    await writeProjectFiles(project.root, {
      ".claude/skills/Alpha/SKILL.md": "one\n",
      ".claude/skills/alpha/SKILL.md": "another\n",
    });

    const config = await adopt(["claude"]);

    expect(config.skills).toHaveLength(1);
    const said = config.problems.join("\n");
    expect(said).toContain(".claude/skills/Alpha");
    expect(said).toContain(".claude/skills/alpha");
  });
});

describe("not adopting what nori-skillsets itself wrote", () => {
  test("says nothing about a skill directory that was entirely nori-skillsets'", async () => {
    // Every file in it is accounted for, so there is no degradation to report — only silence.
    await writeProjectFiles(project.root, { ".claude/skills/nori/SKILL.md": "compiled\n" });

    const config = await adopt(["claude"], [".claude/skills/nori/SKILL.md"]);

    expect(config.skills).toEqual([]);
    expect(config.problems).toEqual([]);
  });

  test("takes only the prose outside nori-skillsets' block in a shared instruction file", async () => {
    await writeProjectFiles(project.root, {
      "CLAUDE.md":
        "my own rules\n\n" +
        "<!-- BEGIN NORI MANAGED BLOCK: base -->\n" +
        "compiled text\n" +
        "<!-- END NORI MANAGED BLOCK: base -->\n",
    });

    const config = await adopt(["claude"]);

    expect(config.instructions).toBe("my own rules");
  });

  test("takes no prose from an instruction file that is entirely nori-skillsets' block", async () => {
    await writeProjectFiles(project.root, {
      "CLAUDE.md":
        "<!-- BEGIN NORI MANAGED BLOCK: base -->\n" +
        "compiled text\n" +
        "<!-- END NORI MANAGED BLOCK: base -->\n",
    });

    const config = await adopt(["claude"]);

    expect(config.instructions).toBeUndefined();
    expect(config.instructionFiles).toEqual([]);
  });

  test("refuses to adopt an instruction file whose sentinels are broken, and says so", async () => {
    // Half a region means nori-skillsets cannot tell which prose is the user's. Guessing would either drop
    // the user's text or adopt nori-skillsets' own, and both are silent losses.
    await writeProjectFiles(project.root, {
      "CLAUDE.md": "my own rules\n<!-- BEGIN NORI MANAGED BLOCK: base -->\ndangling\n",
    });

    const config = await adopt(["claude"]);

    expect(config.instructions).toBeUndefined();
    expect(config.problems.join("\n")).toContain("CLAUDE.md");
  });
});

describe("content the cache has nowhere to put", () => {
  test("does not adopt codex subagents, and reports how many were left", async () => {
    // Codex reads TOML with required keys nori-skillsets has nowhere to get, which is the same wall the
    // forward direction hits when it declines to write them.
    await writeProjectFiles(project.root, {
      ".codex/agents/explorer.toml": 'name = "explorer"\n',
      ".codex/agents/planner.toml": 'name = "planner"\n',
    });

    const config = await adopt(["codex"]);

    expect(config.subagents).toEqual([]);
    const said = config.problems.join("\n");
    // A bare "2" would also be satisfied by the digits in a temp path, which every message carries.
    expect(said).toMatch(/\b2 toml subagents\b/);
    expect(said).toContain(".codex/agents");
  });

  test.each([
    ["mcp servers", ".mcp.json", '{"mcpServers":{}}\n'],
    ["settings", ".claude/settings.json", '{"hooks":{}}\n'],
  ])("does not adopt %s, and names the file", async (_label, file, contents) => {
    await writeProjectFiles(project.root, { [file]: contents });

    const config = await adopt(["claude"]);

    expect(config.problems.join("\n")).toContain(file);
  });
});

describe("prose that would mean something different once compiled", () => {
  test("reports an agent conditional, whose body would be dropped for other agents", async () => {
    // A block tag has to be alone on its line for the engine to act on it, so the fixture has to
    // be the multi-line form — the single-line one is text the compiler passes straight through.
    await writeProjectFiles(project.root, {
      ".claude/skills/alpha/SKILL.md": "# alpha\n{{#claude}}\nonly for claude\n{{/}}\n",
    });

    const config = await adopt(["claude"]);

    expect(config.problems.join("\n")).toContain("{{#claude}}");
  });

  test("says nothing about a name the compiler does not recognise", async () => {
    // The engine acts on five variable names and on tags naming a known agent, and nothing else.
    // Warning about every pair of braces makes the report useless on any file about templating.
    await writeProjectFiles(project.root, { "CLAUDE.md": "Use {{unknown_thing}} freely.\n" });

    const config = await adopt(["claude"]);

    expect(config.problems).toEqual([]);
  });

  test("says nothing about a marker the author already escaped with backticks", async () => {
    await writeProjectFiles(project.root, { "CLAUDE.md": "Write `{{skills_dir}}` to mean it.\n" });

    const config = await adopt(["claude"]);

    expect(config.problems).toEqual([]);
  });
});

describe("a skill two agents disagree about", () => {
  beforeEach(async () => {
    await writeProjectFiles(project.root, {
      ".claude/skills/alpha/SKILL.md": "from claude\n",
      ".cursor/skills/alpha/SKILL.md": "from cursor\n",
    });
  });

  test("keeps both copies, so something later can still choose the other one", async () => {
    // The mechanical read has to pick one, and it picks first-configured. But the losing copy is
    // the whole subject of the decision `--assist` exists to make, and it used to be dropped on
    // the floor the moment the winner was chosen.
    const config = await adopt(["claude", "cursor"]);

    const collision = config.collisions.find((one) => one.name === "alpha");
    expect(collision?.contenders.map((one) => one.from)).toEqual([
      ".claude/skills/alpha",
      ".cursor/skills/alpha",
    ]);
    expect(collision?.contenders.map((one) => fileIn([one.unit], "alpha", "SKILL.md"))).toEqual([
      "from claude\n",
      "from cursor\n",
    ]);
  });

  test("still adopts the first agent's copy and still says so", async () => {
    // Recording the contenders must not change what a run without `--assist` does, or every
    // adoption in the wild changes behaviour on upgrade.
    const config = await adopt(["claude", "cursor"]);

    expect(fileIn(config.skills, "alpha", "SKILL.md")).toBe("from claude\n");
    expect(config.problems.join("\n")).toContain(".cursor/skills/alpha");
  });
});

describe("a subagent two agents disagree about", () => {
  test("is offered as its own kind of choice, not as a skill", async () => {
    // `kind` is what tells a later reader which tree to put the chosen copy back into, so a
    // collision set that only ever says "skill" would be a field with one possible value.
    await writeProjectFiles(project.root, {
      ".claude/agents/reviewer.md": "from claude\n",
      ".cursor/agents/reviewer.md": "from cursor\n",
    });

    const config = await adopt(["claude", "cursor"]);

    expect(config.collisions.map((one) => [one.kind, one.name])).toEqual([
      ["subagent", "reviewer"],
    ]);
  });
});

describe("names that differ only in case", () => {
  test("are not offered as a choice, because portability decided it and preference cannot", async () => {
    // Two such names cannot coexist on macOS or Windows, so this is not a question of which copy
    // is better — a cache entry holding both breaks the moment it is copied to either.
    await writeProjectFiles(project.root, {
      ".claude/skills/Alpha/SKILL.md": "from claude\n",
      ".cursor/skills/alpha/SKILL.md": "from cursor\n",
    });

    const config = await adopt(["claude", "cursor"]);

    expect(config.collisions).toEqual([]);
    expect(config.problems.join("\n")).toContain(".cursor/skills/alpha");
  });
});

describe("a skill only one agent has", () => {
  test("is not offered as a choice when both copies are the same", async () => {
    await writeProjectFiles(project.root, {
      ".claude/skills/alpha/SKILL.md": "# alpha\n",
      ".cursor/skills/alpha/SKILL.md": "# alpha\n",
    });

    const config = await adopt(["claude", "cursor"]);

    expect(config.collisions).toEqual([]);
  });

  test("is not offered as a choice when nothing else claims the name", async () => {
    await writeProjectFiles(project.root, { ".cursor/skills/beta/SKILL.md": "# beta\n" });

    const config = await adopt(["claude", "cursor"]);

    expect(config.collisions).toEqual([]);
  });
});
