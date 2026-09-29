import { applyTestStack } from "../testing/repositorySkillsets.js";
import { removeLayer } from "./stack.js";
import { repositorySkillsetDir as skillsetDir } from "../testing/repositorySkillsets.js";
import { makeRepositoryHome as makeTmpHome } from "../testing/repositorySkillsets.js";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { configSet } from "./config.js";
import { initProject, type InitResult, type InitSuccess } from "./init.js";
import { type AgentName } from "../core/agents.js";
import { compiledStateDir } from "../core/paths.js";
import { readSkillsetAt } from "../core/skillset.js";
import { projectSnapshot, projectTree, writeProjectFiles } from "../testing/projects.js";
import { claudeEnvelope, printingStub, writeStubAgent } from "../testing/stubAgent.js";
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

const run = async (name: string, options: { agents?: Array<string> } = {}): Promise<InitResult> =>
  initProject(
    { root: project.root, name, agents: options.agents as Array<AgentName> | undefined },
    tmp.env,
  );

/** Runs init, failing the test with the reported reason if it did not run. */
const init = async (
  name: string,
  options: { agents?: Array<string> } = {},
): Promise<InitSuccess> => {
  const result = await run(name, options);
  if (!result.ok) {
    throw new Error(`expected an adoption, got ${result.code}: ${result.message}`);
  }
  return result;
};

/** Runs init expecting it to be refused, failing the test if it succeeded. */
const refused = async (name: string, options: { agents?: Array<string> } = {}) => {
  const result = await run(name, options);
  if (result.ok) {
    throw new Error(`expected a refusal, but ${name} was adopted`);
  }
  return result;
};

const read = async (...parts: Array<string>): Promise<string> =>
  fs.readFile(path.join(project.root, ...parts), "utf8");

const sourceFile = async (name: string, ...parts: Array<string>): Promise<string> =>
  fs.readFile(path.join(skillsetDir(name, tmp.env), ...parts), "utf8");

const inCache = async (name: string, ...parts: Array<string>): Promise<boolean> =>
  fs
    .access(path.join(skillsetDir(name, tmp.env), ...parts))
    .then(() => true)
    .catch(() => false);

/** How many times a phrase occurs in a text, for the duplication traps. */
const occurrences = (text: string, phrase: string): number => text.split(phrase).length - 1;

describe("adopting a folder's agent configuration", () => {
  beforeEach(async () => {
    await writeProjectFiles(project.root, {
      "CLAUDE.md": "Always run the tests.\n",
      ".claude/skills/alpha/SKILL.md": "# alpha\n",
      ".claude/agents/reviewer.md": "review carefully\n",
      ".claude/commands/ship.md": "ship it\n",
    });
  });

  test("puts what it found in the backing checkout as a skillset the compiler can read back", async () => {
    await init("adopted");

    const entry = await readSkillsetAt("adopted", skillsetDir("adopted", tmp.env));
    if (!entry.ok) {
      throw new Error(`expected a readable skillset, got ${entry.code}: ${entry.message}`);
    }
    expect(entry.skillset.manifest.version).toBe("1.0.0");
    expect(entry.skillset.instructions).toContain("Always run the tests.");
    expect(entry.skillset.skills.map((skill) => skill.name)).toEqual(["alpha"]);
    expect(entry.skillset.subagents.map((one) => one.name)).toEqual(["reviewer"]);
    expect(entry.skillset.commands.map((one) => one.relative)).toEqual(["ship.md"]);
  });

  test("writes captured skills and subagents into the skillset's skills and agents folders", async () => {
    await init("adopted");

    expect(await sourceFile("adopted", "skills", "alpha", "SKILL.md")).toBe("# alpha\n");
    expect(await sourceFile("adopted", "agents", "reviewer", "SUBAGENT.md")).toBe(
      "review carefully\n",
    );
  });

  test("leaves the instruction prose in the project exactly once", async () => {
    // The prose is adopted into the skillset and compiled straight back into the same file. Copying
    // rather than moving it puts it in the file twice, which every other assertion here would miss.
    await init("adopted");

    expect(occurrences(await read("CLAUDE.md"), "Always run the tests.")).toBe(1);
  });

  test("applies everything it adopted, refusing nothing", async () => {
    const result = await init("adopted");

    expect(result.refusals).toEqual([]);
    expect(result.unchanged).toContain(".claude/commands/ship.md");
    expect(result.unchanged).toContain(".claude/agents/reviewer.md");
  });

  test("supports offline removal and explicit local reapplication", async () => {
    await init("adopted");

    await removeLayer({ all: true, root: project.root }, tmp.env);
    expect(await projectTree(project.root)).not.toContain(".claude/skills/alpha/SKILL.md");

    await applyTestStack({ local: true, root: project.root, names: ["adopted"] }, tmp.env);
    expect(await read(".claude/skills/alpha/SKILL.md")).toBe("# alpha\n");
    expect(occurrences(await read("CLAUDE.md"), "Always run the tests.")).toBe(1);
  });

  test("compiles for the agents the settings name when none are asked for", async () => {
    // Spec §6.6 puts the choice of targets in configuration, never in which directories exist.
    await configSet({ key: "agents", values: ["claude", "cursor"] }, tmp.env);

    const result = await init("adopted");

    expect(result.agents).toEqual(["claude", "cursor"]);
  });
});

describe("adopting a folder with nothing in it to adopt", () => {
  test("says so rather than leaving an empty skillset behind", async () => {
    const result = await refused("adopted");

    expect(result.code).toBe("NOTHING_TO_ADOPT");
    expect(await inCache("adopted", "nori.json")).toBe(false);
  });

  test("names where it looked and what to run instead", async () => {
    const result = await refused("adopted");

    expect(result.message).toContain(".claude/skills");
    expect(result.message).toContain("nori.json");
  });

  test("says why the one thing that was there could not be taken", async () => {
    // A folder can look empty because everything in it was refused. Reporting only "nothing here"
    // drops the one diagnosis the reader could have acted on.
    await writeProjectFiles(project.root, {
      "CLAUDE.md": "my rules\n<!-- BEGIN NORI MANAGED BLOCK: base -->\ndangling\n",
    });

    const result = await refused("adopted");

    expect(result.code).toBe("NOTHING_TO_ADOPT");
    // `CLAUDE.md` alone would pass on the list of places it looked, which names the file anyway.
    expect(result.message).toContain("not adopted");
  });
});

describe("adopting under a name the checkout already has", () => {
  test("refuses, and changes nothing in the project", async () => {
    // The dangerous ordering empties the instruction file before discovering the name is taken,
    // which loses the prose with nowhere to put it.
    await writeProjectFiles(project.root, { "CLAUDE.md": "Always run the tests.\n" });
    await fs.mkdir(skillsetDir("adopted", tmp.env), { recursive: true });
    const before = await projectSnapshot(project.root);

    const result = await refused("adopted");

    expect(result.code).toBe("ALREADY_EXISTS");
    expect(await projectSnapshot(project.root)).toEqual(before);
  });
});

describe("adopting with a repository given as a Git URL", () => {
  test("refuses, because captured content is written into a checkout", async () => {
    await writeProjectFiles(project.root, { "CLAUDE.md": "Always run the tests.\n" });
    await configSet(
      { key: "repository", values: ["https://registrar.example/git/repository.git"] },
      tmp.env,
    );
    const before = await projectSnapshot(project.root);

    const result = await refused("adopted");

    expect(result.message).toMatch(/checkout/);
    expect(await projectSnapshot(project.root)).toEqual(before);
    // A URL read as a path would land relative to wherever the command ran.
    await expect(fs.access(path.resolve("https:"))).rejects.toThrow();
  });
});

describe("adopting for a target nobody recognises", () => {
  test("refuses before writing anything, and suggests the name it meant", async () => {
    await writeProjectFiles(project.root, { "CLAUDE.md": "Always run the tests.\n" });
    const before = await projectSnapshot(project.root);

    const result = await refused("adopted", { agents: ["clade"] });

    expect(result.code).toBe("INVALID_AGENT");
    expect(result.suggestions).toContain("claude");
    expect(await projectSnapshot(project.root)).toEqual(before);
    expect(await inCache("adopted", "nori.json")).toBe(false);
  });
});

describe("prose the compile turns out to refuse", () => {
  test("goes back into the file it was taken from", async () => {
    // Moving the prose is only safe if the compile puts it back. An unclosed code fence is a body
    // the block engine refuses, so the move has to be undone or the file is left empty and the
    // user's rules exist only in the backing checkout they were never told about.
    const prose = "Always run:\n\n```bash\nnpm test\n";
    await writeProjectFiles(project.root, { "CLAUDE.md": prose });

    const result = await init("adopted");

    expect(await read("CLAUDE.md")).toBe(prose);
    expect(result.refusals.map((refusal) => refusal.path)).toContain("CLAUDE.md");
  });

  test("is still recoverable by hand, because the skillset holds it too", async () => {
    await writeProjectFiles(project.root, { "CLAUDE.md": "Always run:\n\n```bash\nnpm test\n" });

    await init("adopted");

    expect(await sourceFile("adopted", "AGENTS.md")).toContain("npm test");
  });
});

describe("adoption with a removed earlier source", () => {
  test("keeps the earlier applied snapshot while adding authored content", async () => {
    await writeProjectFiles(project.root, { "CLAUDE.md": "my own rules\n" });
    await init("first");
    await fs.rm(skillsetDir("first", tmp.env), { recursive: true, force: true });
    await writeProjectFiles(project.root, { ".claude/skills/mine/SKILL.md": "by hand\n" });
    await init("second");
    expect(await read("CLAUDE.md")).toContain("my own rules");
    expect(await sourceFile("second", "skills/mine/SKILL.md")).toBe("by hand\n");
  });
});

describe("adopting a folder nori-skillsets has already compiled into", () => {
  beforeEach(async () => {
    await writeProjectFiles(project.root, {
      "CLAUDE.md": "my own rules\n",
      ".claude/skills/theirs/SKILL.md": "# theirs\n",
    });
    await init("first");
    await writeProjectFiles(project.root, { ".claude/skills/mine/SKILL.md": "written by hand\n" });
  });

  test("takes the hand-written addition and not its own output", async () => {
    await init("second");

    expect(await sourceFile("second", "skills/mine/SKILL.md")).toBe("written by hand\n");
    expect(await inCache("second", "skills/theirs")).toBe(false);
  });

  test("carries no instruction file when every line in one was already nori-skillsets'", async () => {
    // An empty instruction file in the backing checkout is not harmless: it compiles to an empty managed
    // block, which then sits in the user's file for ever saying nothing.
    await init("second");

    expect(await inCache("second", "AGENTS.md")).toBe(false);
  });

  test("adds itself to the stack rather than displacing what was already there", async () => {
    // Replacing the stack would remove the first skillset's block, and with it the prose that had
    // been the user's own text before it was adopted — a deletion nobody asked for.
    const result = await init("second");

    expect(result.layers).toEqual(["first", "second"]);
  });

  test("leaves the prose the earlier adoption moved exactly where it was", async () => {
    await init("second");

    expect(occurrences(await read("CLAUDE.md"), "my own rules")).toBe(1);
  });
});

describe("compiled output nori-skillsets no longer has a manifest for", () => {
  test("is not adopted a second time, because the ignore block still names it", async () => {
    // A colleague who force-adds the compiled files and commits them, then clones somewhere with
    // no `.nori/`, is the case where the manifest is gone and the files are not. Re-adopting them
    // would put a second copy of every skill in the new skillset.
    // The ignore block only names files nori-skillsets owns outright, so the first skillset has to carry a
    // skill for there to be anything for the block to protect.
    await writeProjectFiles(project.root, {
      ".git/HEAD": "ref: refs/heads/main\n",
      "CLAUDE.md": "my own rules\n",
      ".claude/skills/alpha/SKILL.md": "# alpha\n",
    });
    await init("first");
    expect(await read(".gitignore")).toContain(".claude/skills/alpha/SKILL.md");

    await fs.rm(path.join(project.root, ".nori"), { recursive: true, force: true });
    await writeProjectFiles(project.root, { ".claude/skills/mine/SKILL.md": "written by hand\n" });

    await init("second");

    expect(await inCache("second", "skills/mine")).toBe(true);
    expect(await inCache("second", "skills/alpha")).toBe(false);
  });
});

describe("adopting for more than one agent at a time", () => {
  test("compiles the adopted skill into every target's directory", async () => {
    await writeProjectFiles(project.root, {
      "CLAUDE.md": "Always run the tests.\n",
      ".claude/skills/alpha/SKILL.md": "# alpha\n",
    });

    await init("adopted", { agents: ["claude", "cursor"] });

    expect(await read(".cursor/skills/alpha/SKILL.md")).toBe("# alpha\n");
  });

  test("moves the prose out of every file that held it, so it survives once in each", async () => {
    // Emptying only the first file leaves the second holding the same prose outside nori-skillsets' block,
    // which the compile then adds below it.
    await writeProjectFiles(project.root, {
      "CLAUDE.md": "shared prose\n",
      "AGENTS.md": "shared prose\n",
    });

    await init("adopted", { agents: ["claude", "codex"] });

    expect(occurrences(await read("CLAUDE.md"), "shared prose")).toBe(1);
    expect(occurrences(await read("AGENTS.md"), "shared prose")).toBe(1);
  });

  test("reports the instruction file whose prose lost, and leaves that file alone", async () => {
    await writeProjectFiles(project.root, {
      "CLAUDE.md": "claude prose\n",
      "AGENTS.md": "codex prose\n",
    });

    const result = await init("adopted", { agents: ["claude", "codex"] });

    expect(result.notes.join("\n")).toMatch(
      /AGENTS\.md[^\n]*not adopted|not adopted[^\n]*AGENTS\.md/,
    );
    expect(await read("AGENTS.md")).toContain("codex prose");
  });
});

describe("adopted prose the compiler would rewrite", () => {
  test("is reported, and the file is left alone rather than overwritten", async () => {
    // A template marker means one thing on disk and another after expansion, so the compiled text
    // is not what was adopted. The adopt rule only claims a file whose bytes already match, so
    // this lands as an ordinary refusal on a file nori-skillsets never touches.
    await writeProjectFiles(project.root, {
      "CLAUDE.md": "rules\n",
      ".claude/skills/alpha/SKILL.md": "Skills live in {{skills_dir}}.\n",
    });

    const result = await init("adopted");

    expect(result.notes.join("\n")).toContain("{{skills_dir}}");
    expect(await read(".claude/skills/alpha/SKILL.md")).toBe("Skills live in {{skills_dir}}.\n");
  });
});

describe("init in a folder nori-skillsets has already compiled the meta-skill into", () => {
  const META = ".claude/skills/nori-skillsets/SKILL.md";

  test("does not copy nori-skillsets' own meta-skill into the new skillset", async () => {
    // The built-in is nori-skillsets' output, not the user's configuration. Adopting it would freeze a copy
    // of the CLI's own documentation inside a package the user is going to share and publish.
    await writeProjectFiles(project.root, {
      "CLAUDE.md": "Always run the tests.\n",
      ".claude/skills/alpha/SKILL.md": "# alpha\n",
    });
    await init("first");
    expect(await projectTree(project.root)).toContain(META);
    await writeProjectFiles(project.root, { ".claude/skills/beta/SKILL.md": "# beta\n" });

    const second = await init("second");

    expect(second.adopted.skills).toEqual(["beta"]);
  });

  test("does not adopt it even when nothing on disk records that nori-skillsets owns it", async () => {
    // Manual removal of project state leaves generated files behind. Adopting the bundled
    // instructions then would freeze the CLI documentation inside an authored skillset.
    await writeProjectFiles(project.root, { ".claude/skills/alpha/SKILL.md": "# alpha\n" });
    await init("first");
    await fs.rm(compiledStateDir(project.root), { recursive: true, force: true });
    expect(await projectTree(project.root)).toContain(META);

    const second = await init("second");

    expect(second.adopted.skills).toEqual(["alpha"]);
  });
});

describe("init given the name of the built-in layer", () => {
  test("is refused, and makes no authored skillset", async () => {
    await writeProjectFiles(project.root, { ".claude/skills/alpha/SKILL.md": "# alpha\n" });

    const result = await refused("nori");

    expect(result.message).toMatch(/reserved|built-in/i);
    expect(await inCache("nori", "nori.json")).toBe(false);
  });
});

describe("init --assist", () => {
  let agentDir: string;

  beforeEach(async () => {
    agentDir = await fs.mkdtemp(path.join(os.tmpdir(), "nori-init-agent-"));
    await writeProjectFiles(project.root, {
      "CLAUDE.md": "Always run the tests.\n",
      ".claude/skills/alpha/SKILL.md": "# alpha\n",
    });
  });

  afterEach(async () => {
    await fs.rm(agentDir, { recursive: true, force: true });
  });

  /** An agent that answers with exactly `answer`, reachable only through the env. */
  const agentSaying = async (answer: string): Promise<NodeJS.ProcessEnv> => {
    const command = await writeStubAgent(agentDir, "agent", printingStub(claudeEnvelope(answer)));
    return {
      ...tmp.env,
      PATH: process.env.PATH,
      NORI_ASSIST_COMMAND: `'${command}'`,
      NORI_ASSIST_TIMEOUT_MS: "5000",
    };
  };

  /** An env naming a program that is not there, which is every degradation at once. */
  const noAgent = (): NodeJS.ProcessEnv => ({
    ...tmp.env,
    PATH: process.env.PATH,
    NORI_ASSIST_COMMAND: path.join(agentDir, "absent"),
  });

  const assisted = async (
    env: NodeJS.ProcessEnv,
    options: { name?: string; agents?: Array<string>; root?: string } = {},
  ): Promise<InitResult> =>
    initProject(
      {
        root: options.root ?? project.root,
        name: options.name,
        agents: options.agents as Array<AgentName> | undefined,
        assist: "claude",
      },
      env,
    );

  test("adopts under the name the agent chose, when none was given", async () => {
    const env = await agentSaying('{"name":"team-baseline","description":"the team rules"}');

    const result = await assisted(env);

    if (!result.ok) {
      throw new Error(`expected an adoption, got ${result.code}: ${result.message}`);
    }
    expect(result.name).toBe("team-baseline");
    expect(JSON.parse(await sourceFile("team-baseline", "nori.json")).description).toBe(
      "the team rules",
    );
  });

  test("keeps the name the user typed, and asks only for the rest", async () => {
    // A name given on the command line is not a fuzzy part, so nothing the agent says may move it.
    const env = await agentSaying('{"name":"agent-picked","description":"still wanted"}');

    const result = await assisted(env, { name: "mine" });

    if (!result.ok) {
      throw new Error(`expected an adoption, got ${result.code}: ${result.message}`);
    }
    expect(result.name).toBe("mine");
    expect(await inCache("agent-picked", "nori.json")).toBe(false);
    expect(JSON.parse(await sourceFile("mine", "nori.json")).description).toBe("still wanted");
  });

  test("writes no description at all when the agent offers none", async () => {
    // `new` omits unsupplied optional fields rather than writing nulls, and a manifest nori-skillsets wrote
    // has to read back through the same parser that would refuse one.
    const env = await agentSaying('{"name":"nameless"}');

    await assisted(env);

    expect(JSON.parse(await sourceFile("nameless", "nori.json"))).not.toHaveProperty("description");
  });

  test("adopts the copy of a disputed skill the agent chose, not the first one", async () => {
    await writeProjectFiles(project.root, {
      ".claude/skills/alpha/SKILL.md": "the claude copy\n",
      ".cursor/skills/alpha/SKILL.md": "the cursor copy\n",
    });
    const env = await agentSaying('{"name":"chosen","collisions":[{"name":"alpha","keep":1}]}');

    await assisted(env, { agents: ["claude", "cursor"] });

    expect(await sourceFile("chosen", "skills", "alpha", "SKILL.md")).toBe("the cursor copy\n");
  });

  test("keeps the first copy when the agent cannot be reached to choose", async () => {
    // Degradation with nothing pending is the boring case. This is the one the feature exists for.
    await writeProjectFiles(project.root, {
      ".claude/skills/alpha/SKILL.md": "the claude copy\n",
      ".cursor/skills/alpha/SKILL.md": "the cursor copy\n",
    });

    const result = await assisted(noAgent(), { name: "degraded", agents: ["claude", "cursor"] });

    if (!result.ok) {
      throw new Error(`expected an adoption, got ${result.code}: ${result.message}`);
    }
    expect(await sourceFile("degraded", "skills", "alpha", "SKILL.md")).toBe("the claude copy\n");
  });

  test("adopts exactly what a run without the flag would, when the agent cannot be reached", async () => {
    // Principle 7: a missing capability logs and continues. The comparison is against a real
    // mechanical run in its own untouched folder, so the two cannot drift apart on paper.
    const twin = await makeTmpProject();
    const twinHome = await makeTmpHome();
    try {
      const files = {
        "CLAUDE.md": "Always run the tests.\n",
        ".claude/skills/alpha/SKILL.md": "# alpha\n",
      };
      await writeProjectFiles(twin.root, files);
      const mechanical = await initProject({ root: twin.root, name: "adopted" }, twinHome.env);
      if (!mechanical.ok) {
        throw new Error(`expected an adoption, got ${mechanical.code}`);
      }

      const result = await assisted(noAgent(), { name: "adopted" });

      if (!result.ok) {
        throw new Error(`expected an adoption, got ${result.code}: ${result.message}`);
      }
      expect(result.adopted).toEqual(mechanical.adopted);
      const output = async (root: string) =>
        Object.fromEntries(
          Object.entries(await projectSnapshot(root)).filter(
            ([name]) => !name.startsWith(".nori/"),
          ),
        );
      expect(await output(project.root)).toEqual(await output(twin.root));
      expect(result.notes.join("\n")).toMatch(/could not (be )?run|not run|absent/i);
    } finally {
      await twinHome.cleanup();
      await twin.cleanup();
    }
  });

  test("refuses without touching the project when nobody can supply a name", async () => {
    // The one thing that cannot degrade: there is no mechanical name to fall back to, and
    // inventing one from the directory would be a naming rule nothing in the spec grants.
    const before = await projectSnapshot(project.root);

    const result = await assisted(noAgent());

    if (result.ok) {
      throw new Error("expected a refusal, but the folder was adopted");
    }
    expect(result.message).toMatch(/name/i);
    expect(await projectSnapshot(project.root)).toEqual(before);
  });
});

describe("init without --assist", () => {
  test("starts no agent at all, even when one is configured and reachable", async () => {
    // Otherwise the flag is decoration: every adoption on a developer's machine would make a real,
    // billed model call, and this suite would make one per test.
    const agentDir = await fs.mkdtemp(path.join(os.tmpdir(), "nori-unwanted-agent-"));
    try {
      const sentinel = path.join(agentDir, "AGENT-RAN");
      const command = await writeStubAgent(agentDir, "agent", `touch '${sentinel}'`);
      await writeProjectFiles(project.root, { ".claude/skills/alpha/SKILL.md": "# alpha\n" });

      await initProject(
        { root: project.root, name: "adopted" },
        { ...tmp.env, PATH: process.env.PATH, NORI_ASSIST_COMMAND: `'${command}'` },
      );

      expect(
        await fs
          .access(sentinel)
          .then(() => true)
          .catch(() => false),
      ).toBe(false);
    } finally {
      await fs.rm(agentDir, { recursive: true, force: true });
    }
  });
});

describe("init with neither a name nor an agent to ask", () => {
  test("is refused as usage, because the CLI could have said so before reading anything", async () => {
    await writeProjectFiles(project.root, { ".claude/skills/alpha/SKILL.md": "# alpha\n" });
    const before = await projectSnapshot(project.root);

    const result = await initProject({ root: project.root }, tmp.env);

    if (result.ok) {
      throw new Error("expected a refusal, but the folder was adopted");
    }
    expect(result.usage).toBe(true);
    expect(await projectSnapshot(project.root)).toEqual(before);
  });
});
