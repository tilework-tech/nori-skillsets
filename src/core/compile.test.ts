import fs from "node:fs/promises";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { compile, describeReport, type CompileReport } from "./compile.js";
import { loadMetaSkill } from "./metaSkill.js";
import { applyOutputs } from "./output.js";
import { readSkillset, type Skillset } from "./skillset.js";
import { writeSkillset, type SkillsetSpec } from "../testing/skillsets.js";
import { makeTmpHome, makeTmpProject, type TmpHome, type TmpProject } from "../testing/tmpHome.js";
import type { AgentName } from "./agents.js";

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

/** Puts a skillset in the cache and reads it back as a layer the compiler can take. */
const layer = async (name: string, spec: SkillsetSpec): Promise<Skillset> => {
  await writeSkillset(tmp, name, spec);
  const result = await readSkillset(name, tmp.env);
  if (!result.ok) {
    throw new Error(`expected a skillset, got ${result.code}: ${result.message}`);
  }
  return result.skillset;
};

/** Compiles a stack, failing the test if the compile was refused. */
const compiled = (
  layers: Array<Skillset>,
  agents: Array<AgentName> = ["claude"],
  builtin?: Skillset,
) => {
  const result = compile({ root: project.root, layers, agents, strict: false, builtin });
  if (!result.ok) {
    throw new Error(`expected a compile, got ${result.code}: ${result.message}`);
  }
  return result;
};

/** Compiles a stack and writes it into the project, returning every file that ended up there. */
const build = async (
  layers: Array<Skillset>,
  agents: Array<AgentName> = ["claude"],
  builtin?: Skillset,
) => {
  const { request, report } = compiled(layers, agents, builtin);
  const outcome = await applyOutputs(request);
  if (!outcome.ok) {
    throw new Error(`expected an apply, got ${outcome.code}: ${outcome.message}`);
  }
  const names = await fs.readdir(project.root, { recursive: true });
  const files: Array<string> = [];
  for (const name of names) {
    if ((await fs.stat(path.join(project.root, name))).isFile()) {
      files.push(name.split(path.sep).join("/"));
    }
  }
  return { files: files.sort(), outcome, report };
};

/** The report as the CLI would print it, so a test asserts on what a reader is actually shown. */
const said = (report: CompileReport): Array<string> => describeReport(report);

const readProject = (relative: string): Promise<string> =>
  fs.readFile(path.join(project.root, relative), "utf8");

describe("a single layer compiled for one agent", () => {
  test("puts its skills where that agent reads them", async () => {
    const only = await layer("base", {
      instructions: "follow the playbook\n",
      inlinedSkills: { planning: { "SKILL.md": "plan first\n" } },
    });

    const { files } = await build([only]);

    expect(files).toContain(".claude/skills/planning/SKILL.md");
    expect(await readProject(".claude/skills/planning/SKILL.md")).toBe("plan first\n");
  });

  test("puts its instructions in a managed block in that agent's instruction file", async () => {
    const only = await layer("base", { instructions: "follow the playbook\n" });

    await build([only]);

    const text = await readProject("CLAUDE.md");
    expect(text).toContain("<!-- BEGIN NORI MANAGED BLOCK: base -->");
    expect(text).toContain("follow the playbook");
  });

  test("names the layer and the version it came from inside the block", async () => {
    // Spec §6.2 asks for a provenance header. The sentinel already carries the layer name, so the
    // version is the part a reader cannot otherwise get without opening the manifest.
    const only = await layer("base", { version: "2.4.0", instructions: "text\n" });

    await build([only]);

    expect(await readProject("CLAUDE.md")).toContain("base@2.4.0");
  });

  test("writes nothing the second time, because the compile is a function of its inputs", async () => {
    const only = await layer("base", {
      instructions: "text\n",
      inlinedSkills: { planning: { "SKILL.md": "plan\n" } },
    });
    await build([only]);

    const { outcome } = await build([only]);

    expect(outcome.written).toEqual([]);
    expect(outcome.unchanged.sort()).toEqual([".claude/skills/planning/SKILL.md", "CLAUDE.md"]);
  });
});

describe("two layers in a stack", () => {
  test("contribute their skills to one flat directory", async () => {
    const first = await layer("org", { inlinedSkills: { a: { "SKILL.md": "a\n" } } });
    const second = await layer("mine", { inlinedSkills: { b: { "SKILL.md": "b\n" } } });

    const { files } = await build([first, second]);

    expect(files).toContain(".claude/skills/a/SKILL.md");
    expect(files).toContain(".claude/skills/b/SKILL.md");
  });

  test("put their instruction blocks in stack order, so the later one reads last", async () => {
    // Ordered concatenation with earlier layers first: later text wins on recency, which is what
    // makes "personal overrides org" true without inventing a precedence rule.
    const first = await layer("org", { instructions: "org says\n" });
    const second = await layer("mine", { instructions: "I say\n" });

    await build([first, second]);

    const text = await readProject("CLAUDE.md");
    expect(text).toContain("org says");
    expect(text).toContain("I say");
    expect(text.indexOf("org says")).toBeLessThan(text.indexOf("I say"));
  });
});

describe("two layers shipping a skill of the same name", () => {
  test("compile to one skill, taken from the later layer when neither is versioned", async () => {
    const first = await layer("org", { inlinedSkills: { quux: { "SKILL.md": "org copy\n" } } });
    const second = await layer("mine", { inlinedSkills: { quux: { "SKILL.md": "my copy\n" } } });

    await build([first, second]);

    expect(await readProject(".claude/skills/quux/SKILL.md")).toBe("my copy\n");
  });

  test("report the collision naming both layers, not just the file", async () => {
    // Kustomize names the colliding resource and never the two overlays that contributed it, which
    // is why every report of that error is somebody grepping for the second one.
    const first = await layer("org", { inlinedSkills: { quux: { "SKILL.md": "org copy\n" } } });
    const second = await layer("mine", { inlinedSkills: { quux: { "SKILL.md": "my copy\n" } } });

    const { report } = await build([first, second]);

    expect(said(report)).toContainEqual(
      expect.stringMatching(/quux.*\borg\b.*\bmine\b|quux.*\bmine\b.*\borg\b/),
    );
  });

  test("take the higher version when they are versioned, whichever layer holds it", async () => {
    // Highest-wins is max-of-the-minimums: a skillset may receive a newer skill than its author
    // tested against, but never an older one than it declared.
    const first = await layer("org", {
      skills: { quux: { version: "2.0.0", files: { "SKILL.md": "new one\n" } } },
    });
    const second = await layer("mine", {
      skills: { quux: { version: "1.0.0", files: { "SKILL.md": "old one\n" } } },
    });

    await build([first, second]);

    expect(await readProject(".claude/skills/quux/SKILL.md")).toBe("new one\n");
  });

  test("record whose floor lost, because it cannot be reconstructed afterwards", async () => {
    // Go resolves this way and reports nothing, and eight years of "which module picked this
    // version?" issues say the losing requirement has to be emitted while it is still known.
    const first = await layer("org", {
      version: "9.9.9",
      dependencies: { skills: { quux: "3.4.5" } },
      skills: { quux: { version: "3.4.5", files: { "SKILL.md": "old\n" } } },
    });
    const second = await layer("mine", {
      version: "8.8.8",
      dependencies: { skills: { quux: "6.7.8" } },
      skills: { quux: { version: "6.7.8", files: { "SKILL.md": "new\n" } } },
    });

    const { report } = await build([first, second]);

    expect(said(report)).toContainEqual(expect.stringMatching(/quux.*6\.7\.8/));
    expect(said(report)).toContainEqual(expect.stringMatching(/\borg\b.*3\.4\.5|3\.4\.5.*\borg\b/));
  });

  test("come from the winning layer whole, never merged file by file", async () => {
    // A skill assembled from two layers is a version neither author tested and no lock describes.
    const first = await layer("org", {
      skills: {
        quux: { version: "1.0.0", files: { "SKILL.md": "old\n", "references/old.md": "x\n" } },
      },
    });
    const second = await layer("mine", {
      skills: {
        quux: { version: "2.0.0", files: { "SKILL.md": "new\n", "references/new.md": "y\n" } },
      },
    });

    const { files } = await build([first, second]);

    expect(files).toContain(".claude/skills/quux/references/new.md");
    expect(files).not.toContain(".claude/skills/quux/references/old.md");
  });
});

describe("two layers shipping a command of the same name", () => {
  test("take the later one, since a command carries no version to compare", async () => {
    const first = await layer("org", { commands: { ship: "org's way\n" } });
    const second = await layer("mine", { commands: { ship: "my way\n" } });

    const { report } = await build([first, second]);

    expect(await readProject(".claude/commands/ship.md")).toBe("my way\n");
    expect(said(report)).toContainEqual(expect.stringMatching(/ship/));
  });
});

describe("a stack the compiler had to resolve, under --strict", () => {
  test("is refused when two layers disagree about a skill's version", async () => {
    const first = await layer("org", {
      skills: { quux: { version: "1.0.0", files: { "SKILL.md": "a\n" } } },
    });
    const second = await layer("mine", {
      skills: { quux: { version: "2.0.0", files: { "SKILL.md": "b\n" } } },
    });

    const result = compile({
      root: project.root,
      layers: [first, second],
      agents: ["claude"],
      strict: true,
    });

    if (result.ok) {
      throw new Error("expected a refusal");
    }
    expect(result.message).toContain("quux");
  });

  test("still compiles when there was nothing to resolve", async () => {
    const first = await layer("org", { inlinedSkills: { a: { "SKILL.md": "a\n" } } });
    const second = await layer("mine", { inlinedSkills: { b: { "SKILL.md": "b\n" } } });

    expect(
      compile({ root: project.root, layers: [first, second], agents: ["claude"], strict: true }).ok,
    ).toBe(true);
  });
});

describe("compiling for two agents that read the same instruction file", () => {
  test("writes one block per layer into it, not one per agent", async () => {
    // Codex and Cursor both read a root AGENTS.md. Two blocks with the same layer name in one file
    // is a state the block engine refuses outright, so this has to be resolved before the write.
    const only = await layer("base", { instructions: "shared text\n" });

    const { outcome } = await build([only], ["codex", "cursor"]);

    expect(outcome.refusals).toEqual([]);
    const text = await readProject("AGENTS.md");
    expect(text.match(/BEGIN NORI MANAGED BLOCK: base/g)).toHaveLength(1);
  });

  test("keeps content either of them was named in", async () => {
    const only = await layer("base", {
      instructions: "{{#codex}}\ncodex line\n{{/}}\n{{#cursor}}\ncursor line\n{{/}}\n",
    });

    await build([only], ["codex", "cursor"]);

    const text = await readProject("AGENTS.md");
    expect(text).toContain("codex line");
    expect(text).toContain("cursor line");
  });

  test("still gives each of them its own skills directory", async () => {
    const only = await layer("base", { inlinedSkills: { a: { "SKILL.md": "a\n" } } });

    const { files } = await build([only], ["codex", "cursor"]);

    expect(files).toContain(".agents/skills/a/SKILL.md");
    expect(files).toContain(".cursor/skills/a/SKILL.md");
  });
});

describe("content a target cannot hold", () => {
  test("is dropped and reported, naming the target, the count and what went", async () => {
    // Codex has no project command directory. Writing the files anywhere else would be the silent
    // degradation explicit target selection exists to prevent.
    const only = await layer("base", {
      commands: { ship: "a\n", revert: "b\n", audit: "c\n" },
    });

    const { files, report } = await build([only], ["codex"]);

    expect(files.filter((file) => file.includes("command"))).toEqual([]);
    expect(said(report)).toContainEqual(expect.stringMatching(/codex.*\b3\b.*command/));
  });

  test("is written for the target that can hold it, in the same compile", async () => {
    const only = await layer("base", { commands: { ship: "ship it\n" } });

    const { files } = await build([only], ["claude", "codex"]);

    expect(files).toContain(".claude/commands/ship.md");
  });

  test("is not reported at all for a target that dropped nothing", async () => {
    const only = await layer("base", { inlinedSkills: { a: { "SKILL.md": "a\n" } } });

    const { report } = await build([only], ["claude", "codex"]);

    expect(report.gaps).toEqual([]);
  });
});

describe("subagents", () => {
  test("compile to one file each where the target reads markdown", async () => {
    const only = await layer("base", { inlinedSubagents: { reviewer: "review things\n" } });

    const { files } = await build([only], ["claude"]);

    expect(files).toContain(".claude/agents/reviewer.md");
    expect(await readProject(".claude/agents/reviewer.md")).toBe("review things\n");
  });

  test("are dropped and reported where the target reads a format nori-skillsets cannot write", async () => {
    // Codex takes TOML with required keys nori-skillsets has nowhere to get. A markdown file written into
    // .codex/agents/ would look installed and never be read.
    const only = await layer("base", { inlinedSubagents: { reviewer: "review things\n" } });

    const { files, report } = await build([only], ["codex"]);

    expect(files.filter((file) => file.startsWith(".codex/agents"))).toEqual([]);
    expect(said(report)).toContainEqual(expect.stringMatching(/codex.*\b1\b.*subagent/));
  });
});

describe("template variables", () => {
  test("resolve to the directory the compiled output actually landed in", async () => {
    const only = await layer("base", { instructions: "skills live in {{skills_dir}}\n" });

    await build([only], ["claude"]);

    expect(await readProject("CLAUDE.md")).toContain(path.join(project.root, ".claude", "skills"));
  });

  test("expand to nothing in a file whose readers disagree about their value", async () => {
    // Codex and Cursor share AGENTS.md but not a skills directory, so there is no honest single
    // answer. Picking one reader's value would put a path in front of an agent that cannot use it.
    const only = await layer("base", { instructions: "skills live in {{skills_dir}}\n" });

    const { report } = await build([only], ["codex", "cursor"]);

    const text = await readProject("AGENTS.md");
    expect(text).toContain("skills live in \n");
    expect(text).not.toContain(".agents/skills");
    expect(text).not.toContain(".cursor/skills");
    expect(said(report)).toContainEqual(expect.stringMatching(/skills_dir/));
  });
});

describe("a layer with no instruction file", () => {
  test("contributes no block rather than an empty one", async () => {
    const only = await layer("quiet", { inlinedSkills: { a: { "SKILL.md": "a\n" } } });

    const { files } = await build([only]);

    expect(files).not.toContain("CLAUDE.md");
  });
});

describe("a unit's own nori.json", () => {
  test("does not follow it into the compiled output", async () => {
    // It describes the unit to nori-skillsets. Copying it into an agent's skills directory would put a file
    // there the agent has no use for, inside a tree the Agent Skills spec gives a fixed shape.
    const only = await layer("base", {
      skills: { quux: { version: "1.0.0", files: { "SKILL.md": "a\n" } } },
    });

    const { files } = await build([only]);

    expect(files.filter((file) => !file.startsWith(".nori/"))).toEqual([
      ".claude/skills/quux/SKILL.md",
    ]);
  });
});

describe("the same skillset named twice in one stack", () => {
  test("is refused, because its two blocks could not both be written", async () => {
    // `nori-skillsets switch alpha alpha` is trivially typeable, and two blocks carrying one layer name in a
    // file is a state the block engine refuses outright — better to say so before anything is
    // written than to have the write half report it.
    const only = await layer("base", { instructions: "text\n" });

    const result = compile({
      root: project.root,
      layers: [only, only],
      agents: ["claude"],
      strict: false,
    });

    if (result.ok) {
      throw new Error("expected a refusal");
    }
    expect(result.code).toBe("COMPILE_INVALID");
    expect(result.message).toContain("base");
  });
});

describe("two agents whose instruction files are different", () => {
  test("each get the layer's block in their own file", async () => {
    const only = await layer("base", { instructions: "shared advice\n" });

    await build([only], ["claude", "codex"]);

    expect(await readProject("CLAUDE.md")).toContain("shared advice");
    expect(await readProject("AGENTS.md")).toContain("shared advice");
  });
});

describe("the variables every target can answer", () => {
  test("still resolve in a file whose readers disagree about the others", async () => {
    // `project_dir` is the same for both readers of AGENTS.md, so blanking `skills_dir` there must
    // not take the whole set down with it.
    const only = await layer("base", { instructions: "the project is at {{project_dir}}\n" });

    await build([only], ["codex", "cursor"]);

    expect(await readProject("AGENTS.md")).toContain(`the project is at ${project.root}`);
  });
});

describe("a subagent shipping more than its SUBAGENT.md", () => {
  test("compiles the entry file and says what it left behind", async () => {
    // No target reads a directory of subagent files, so the extras are dropped. Dropping them
    // quietly would be data loss on an ordinary authoring mistake.
    await writeSkillset(tmp, "base", {
      inlinedSubagents: { reviewer: "review things\n" },
      extraFiles: { "inlined-subagents/reviewer/notes.md": "background\n" },
    });
    const read = await readSkillset("base", tmp.env);
    if (!read.ok) {
      throw new Error("expected a skillset");
    }

    const { files, report } = await build([read.skillset], ["claude"]);

    expect(files.filter((file) => !file.startsWith(".nori/"))).toEqual([
      ".claude/agents/reviewer.md",
    ]);
    expect(said(report)).toContainEqual(expect.stringMatching(/reviewer.*notes\.md/));
  });
});

describe("two layers shipping the same version of a skill", () => {
  test("take the later layer's copy, the way an unversioned pair does", async () => {
    const first = await layer("org", {
      skills: { quux: { version: "1.5.0", files: { "SKILL.md": "org copy\n" } } },
    });
    const second = await layer("mine", {
      skills: { quux: { version: "1.5.0", files: { "SKILL.md": "my copy\n" } } },
    });

    const { report } = await build([first, second]);

    expect(await readProject(".claude/skills/quux/SKILL.md")).toBe("my copy\n");
    expect(said(report)).toContainEqual(expect.stringMatching(/quux.*later layer/));
  });
});

describe("the built-in layer the CLI contributes", () => {
  /** The bundled meta-skill, as the only production caller supplies it. */
  const builtin = async (): Promise<Skillset> => {
    const loaded = await loadMetaSkill();
    if (loaded.layer === undefined) {
      throw new Error(`expected the bundled meta-skill: ${loaded.problems.join("; ")}`);
    }
    return loaded.layer;
  };

  const shippedBody = async (): Promise<string> => {
    const body = (await builtin()).skills[0]?.files.find(
      (file) => file.relative === "SKILL.md",
    )?.contents;
    if (body === undefined) {
      throw new Error("expected the bundled meta-skill to carry a SKILL.md");
    }
    return body;
  };

  test("puts its skill where every configured agent reads one", async () => {
    const only = await layer("base", { instructions: "text\n" });

    const { files } = await build([only], ["claude", "cursor"], await builtin());

    expect(files).toContain(".claude/skills/nori-skillsets/SKILL.md");
    expect(files).toContain(".cursor/skills/nori-skillsets/SKILL.md");
  });

  test("delivers the shipped body unchanged, marker for marker", async () => {
    // Everything compiled goes through template expansion, and a fence is no protection from it.
    // Comparing against what was loaded is what makes an accidentally-live marker a failing test
    // rather than a silent rewrite of what the agent reads.
    const only = await layer("base", { instructions: "text\n" });

    await build([only], ["claude"], await builtin());

    expect(await readProject(".claude/skills/nori-skillsets/SKILL.md")).toBe(await shippedBody());
  });

  test("loses the name to a skillset that ships a skill of its own by that name", async () => {
    // The reason it is a layer and not an injected file: it goes through the ordinary selection
    // pass, so an override resolves and is reported instead of colliding into two writes of one
    // path, which the writer refuses outright.
    const only = await layer("base", {
      inlinedSkills: { "nori-skillsets": { "SKILL.md": "my own version\n" } },
    });

    const { report } = await build([only], ["claude"], await builtin());

    expect(await readProject(".claude/skills/nori-skillsets/SKILL.md")).toBe("my own version\n");
    expect(said(report)).toContainEqual(expect.stringMatching(/nori-skillsets.*base wins/));
  });

  test("loses to a skillset's own copy however old that copy says it is", async () => {
    // Selection is highest-wins, so a built-in carrying the CLI's version would beat an override
    // pinned at 0.0.1 and quietly reinstate itself over the copy the author chose.
    const only = await layer("base", {
      skills: { "nori-skillsets": { version: "0.0.1", files: { "SKILL.md": "ancient\n" } } },
    });

    await build([only], ["claude"], await builtin());

    expect(await readProject(".claude/skills/nori-skillsets/SKILL.md")).toBe("ancient\n");
  });

  test("does not make --strict refuse a stack the user has no conflict in", async () => {
    // --strict exists so a user can refuse to let nori-skillsets choose between *their* layers. A collision
    // with the built-in is always settled the same way and needs no decision, so erroring would
    // make a skillset that deliberately overrides the meta-skill uncompilable under --strict.
    const only = await layer("base", {
      inlinedSkills: { "nori-skillsets": { "SKILL.md": "my own version\n" } },
    });

    const result = compile({
      root: project.root,
      layers: [only],
      agents: ["claude"],
      strict: true,
      builtin: await builtin(),
    });

    if (!result.ok) {
      throw new Error(`expected a compile, got ${result.code}: ${result.message}`);
    }
    expect(result.request.files.map((file) => file.path)).toContain(
      ".claude/skills/nori-skillsets/SKILL.md",
    );
  });

  test("still lets --strict refuse two layers fighting over the meta-skill's own name", async () => {
    // The exemption is scoped to the built-in *layer*, not to the name it happens to use. Scoping
    // it to the name instead is a natural mis-edit that nothing else here would catch, and it would
    // silently drop a conflict between two layers the user really does have to choose between.
    const first = await layer("org", {
      inlinedSkills: { "nori-skillsets": { "SKILL.md": "org\n" } },
    });
    const second = await layer("mine", {
      inlinedSkills: { "nori-skillsets": { "SKILL.md": "mine\n" } },
    });

    const result = compile({
      root: project.root,
      layers: [first, second],
      agents: ["claude"],
      strict: true,
      builtin: await builtin(),
    });

    if (result.ok) {
      throw new Error("expected a refusal");
    }
    expect(result.code).toBe("STRICT_CONFLICT");
  });

  test("still lets --strict refuse a conflict between two layers the user chose", async () => {
    const first = await layer("org", { inlinedSkills: { quux: { "SKILL.md": "org\n" } } });
    const second = await layer("mine", { inlinedSkills: { quux: { "SKILL.md": "mine\n" } } });

    const result = compile({
      root: project.root,
      layers: [first, second],
      agents: ["claude"],
      strict: true,
      builtin: await builtin(),
    });

    if (result.ok) {
      throw new Error("expected a refusal");
    }
    expect(result.code).toBe("STRICT_CONFLICT");
  });

  test("contributes its file without joining the layers the folder records", async () => {
    // `switch` with no arguments restores by resolving the recorded names out of the cache, and the
    // built-in has no cache entry to resolve. Recording it would break the restore contract §9
    // makes clear's safety rest on.
    const only = await layer("base", { instructions: "text\n" });

    const { request } = compiled([only], ["claude"], await builtin());

    expect(request.files.map((file) => file.path)).toContain(
      ".claude/skills/nori-skillsets/SKILL.md",
    );
    expect(request.layers.map((one) => one.name)).toEqual(["base"]);
  });
});

describe("hooks compilation", () => {
  const sampleHooks = {
    PreToolUse: [{ matcher: "Write", hooks: [{ type: "command", command: "echo check" }] }],
  };

  test("a layer with hooks produces a merge key for claude's settings.json", async () => {
    const only = await layer("base", { hooks: sampleHooks });

    const { request } = compiled([only], ["claude"]);

    const mergeKey = request.mergeKeys?.find(
      (mk) => mk.path === ".claude/settings.json" && mk.key === "hooks",
    );
    expect(mergeKey).toBeDefined();
    expect(mergeKey?.value).toEqual(sampleHooks);
    expect(mergeKey?.layer).toBe("base");
  });

  test("a layer with hooks produces a file for standalone hooks targets", async () => {
    const only = await layer("base", { hooks: sampleHooks });

    const { request } = compiled([only], ["codex"]);

    const file = request.files.find((f) => f.path === ".codex/hooks.json");
    expect(file).toBeDefined();
    expect(JSON.parse(file!.contents)).toEqual(sampleHooks);
    expect(file?.layer).toBe("base");
  });

  test("last layer wins when two layers carry hooks", async () => {
    const first = await layer("org", {
      hooks: {
        PreToolUse: [{ matcher: "Read", hooks: [{ type: "command", command: "echo old" }] }],
      },
    });
    const second = await layer("mine", { hooks: sampleHooks });

    const { request } = compiled([first, second], ["claude"]);

    const mergeKey = request.mergeKeys?.find(
      (mk) => mk.path === ".claude/settings.json" && mk.key === "hooks",
    );
    expect(mergeKey?.value).toEqual(sampleHooks);
    expect(mergeKey?.layer).toBe("mine");
  });

  test("a layer with no hooks produces no hooks output", async () => {
    const only = await layer("base", { instructions: "no hooks here\n" });

    const { request } = compiled([only], ["claude"]);

    const mergeKey = request.mergeKeys?.find((mk) => mk.key === "hooks");
    expect(mergeKey).toBeUndefined();
  });

  test("hooks compile for all three agents at once", async () => {
    const only = await layer("base", { hooks: sampleHooks });

    const { request } = compiled([only], ["claude", "codex", "cursor"]);

    const claudeMerge = request.mergeKeys?.find(
      (mk) => mk.path === ".claude/settings.json" && mk.key === "hooks",
    );
    expect(claudeMerge).toBeDefined();

    const codexFile = request.files.find((f) => f.path === ".codex/hooks.json");
    expect(codexFile).toBeDefined();

    const cursorFile = request.files.find((f) => f.path === ".cursor/hooks.json");
    expect(cursorFile).toBeDefined();
  });
});
