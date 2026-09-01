import { describe, expect, test } from "vitest";

import { buildPlugin, type PluginBuild } from "./plugin.js";
import type { Skillset, SkillsetUnit } from "./skillset.js";

const MANIFEST = { name: "alpha", version: "1.0.0", type: "skillset" } as const;

const skillset = (over: Partial<Skillset> = {}): Skillset => ({
  name: "alpha",
  dir: "/cache/alpha",
  manifest: { ...MANIFEST },
  instructions: undefined,
  skills: [],
  subagents: [],
  commands: [],
  hooks: undefined,
  floors: { skills: {}, subagents: {} },
  problems: [],
  ...over,
});

const skill = (name: string, files: Record<string, string>): SkillsetUnit => ({
  name,
  version: undefined,
  origin: "inlined",
  files: Object.entries(files).map(([relative, contents]) => ({ relative, contents })),
});

const subagent = (name: string, body: string): SkillsetUnit => skill(name, { "SUBAGENT.md": body });

/**
 * The contents written at one path.
 *
 * Refuses a second entry at the same path rather than taking the first: the writer would put one
 * file there and clobber it with the other, so two entries is a build that cannot be written.
 */
const at = (build: PluginBuild, wanted: string): string => {
  const found = build.files.filter((file) => file.path === wanted);
  if (found.length === 0) {
    throw new Error(`nothing at ${wanted}; the build wrote ${paths(build).join(", ")}`);
  }
  if (found.length > 1) {
    throw new Error(`${found.length} entries at ${wanted}, which cannot all be written`);
  }
  return found[0]?.contents as string;
};

const paths = (build: PluginBuild): Array<string> => build.files.map((file) => file.path).sort();

const noteCodes = (build: PluginBuild): Array<string> => build.notes.map((note) => note.code);

const manifestOf = (build: PluginBuild): Record<string, unknown> =>
  JSON.parse(at(build, ".claude-plugin/plugin.json")) as Record<string, unknown>;

/** The frontmatter of an emitted skill, as field name -> raw value. */
const frontmatter = (body: string): Map<string, string> => {
  const lines = body.split("\n");
  if (lines[0] !== "---") {
    throw new Error(`the skill opens with ${JSON.stringify(lines[0])} rather than frontmatter`);
  }
  const end = lines.indexOf("---", 1);
  if (end === -1) {
    throw new Error("the skill's frontmatter is never closed");
  }
  const fields = new Map<string, string>();
  for (const line of lines.slice(1, end)) {
    const match = /^([A-Za-z_-]+):[ \t]*(.*)$/.exec(line);
    if (match !== null) {
      fields.set(match[1] as string, match[2] as string);
    }
  }
  return fields;
};

describe("where the components land", () => {
  test("writes every component at the root and only the manifest under .claude-plugin", () => {
    // The most expensive mistake available here, and `claude plugin validate` was verified not to
    // catch it: a plugin with its components under `.claude-plugin/` passes validation, installs,
    // reports success, and is never read. The set is exact so a stray file — a marketplace manifest,
    // a README, an instruction file at the root — cannot appear unnoticed either.
    const build = buildPlugin(
      skillset({
        instructions: "prose\n",
        skills: [skill("greet", { "SKILL.md": "hello\n" })],
        subagents: [subagent("checker", "check\n")],
        commands: [{ relative: "review.md", contents: "review\n" }],
      }),
    );

    expect(paths(build)).toEqual([
      ".claude-plugin/plugin.json",
      "agents/checker.md",
      "commands/review.md",
      "skills/greet/SKILL.md",
      "skills/instructions/SKILL.md",
    ]);
  });

  test("puts a skill where Claude reads one", () => {
    const build = buildPlugin(skillset({ skills: [skill("greet", { "SKILL.md": "hello\n" })] }));

    expect(at(build, "skills/greet/SKILL.md")).toBe("hello\n");
  });

  test("puts a subagent at agents/<name>.md, carrying the body it shipped", () => {
    const build = buildPlugin(skillset({ subagents: [subagent("checker", "check things\n")] }));

    expect(at(build, "agents/checker.md")).toBe("check things\n");
  });

  test("puts a command at commands/<name>.md, keeping the tree it was filed under", () => {
    const build = buildPlugin(
      skillset({
        commands: [
          { relative: "review.md", contents: "review it\n" },
          { relative: "team/standup.md", contents: "stand up\n" },
        ],
      }),
    );

    expect(at(build, "commands/review.md")).toBe("review it\n");
    expect(at(build, "commands/team/standup.md")).toBe("stand up\n");
  });

  test("keeps the reference files a skill ships beside its SKILL.md", () => {
    const build = buildPlugin(
      skillset({
        skills: [skill("greet", { "SKILL.md": "hello\n", "reference/table.md": "rows\n" })],
      }),
    );

    expect(at(build, "skills/greet/reference/table.md")).toBe("rows\n");
  });

  test("drops what a subagent ships beside its entry file, and names what it dropped", () => {
    // The project compile reports the same drop for the same input. A user told about it by one
    // verb and not the other would reasonably conclude the file survived here.
    const build = buildPlugin(
      skillset({
        subagents: [skill("checker", { "SUBAGENT.md": "check\n", "notes.md": "unread\n" })],
      }),
    );

    expect(paths(build)).toEqual([".claude-plugin/plugin.json", "agents/checker.md"]);
    expect(noteCodes(build)).toEqual(["SUBAGENT_FILE_DROPPED"]);
    expect(build.notes[0]?.message).toContain("notes.md");
  });
});

describe("the plugin manifest", () => {
  test("carries the name and version the skillset is addressed by", () => {
    const build = buildPlugin(
      skillset({ name: "alpha", manifest: { ...MANIFEST, version: "2.3.4" } }),
    );

    expect(manifestOf(build)).toMatchObject({ name: "alpha", version: "2.3.4" });
  });

  test("names the cache directory rather than whatever the manifest calls itself", () => {
    // The directory name is the unit's address in the cache and wins over `nori.json`'s own `name`,
    // which nothing cross-checks. It is also the name an agent sees in `/name:skill`.
    const build = buildPlugin(
      skillset({ name: "alpha", manifest: { ...MANIFEST, name: "something-else" } }),
    );

    expect(manifestOf(build).name).toBe("alpha");
  });

  test("carries the description, which is what a reader browsing plugins is shown", () => {
    const build = buildPlugin(skillset({ manifest: { ...MANIFEST, description: "does things" } }));

    expect(manifestOf(build).description).toBe("does things");
  });

  test("carries the license and keywords, which the manifest schema accepts as they stand", () => {
    // Both are recognised optional fields. That matters in the negative direction too: a recognised
    // field of the wrong type is a load failure, so `keywords` has to arrive as an array.
    const build = buildPlugin(
      skillset({ manifest: { ...MANIFEST, license: "Apache-2.0", keywords: ["one", "two"] } }),
    );

    expect(manifestOf(build)).toMatchObject({ license: "Apache-2.0", keywords: ["one", "two"] });
  });

  test("writes the owner as an author object, because a bare string fails to load", () => {
    // Verified against Claude Code v2.1.233: `author` as a string is a hard error,
    // `author: Invalid input: expected object, received string`.
    const build = buildPlugin(skillset({ manifest: { ...MANIFEST, owner: "jane@corp.com" } }));

    expect(manifestOf(build).author).toEqual({ name: "jane@corp.com" });
  });

  test("leaves out what the skillset never declared, and declares no component paths", () => {
    // The path fields are the notable absence: the vendor reference says they replace the default
    // directory and SchemaStore says they add to it, and the two answers differ by whether half the
    // plugin loads. Writing neither leaves the verified default scan in charge.
    const build = buildPlugin(skillset({ skills: [skill("greet", { "SKILL.md": "hi\n" })] }));

    expect(Object.keys(manifestOf(build)).sort()).toEqual(["name", "version"]);
  });

  test("carries none of what nori.json says for nori's own purposes", () => {
    // `type` and `dependencies` describe the unit to nori. A recognised plugin field of the wrong
    // type is a load failure, so passing the manifest through wholesale is not an option.
    const build = buildPlugin(
      skillset({
        manifest: {
          ...MANIFEST,
          dependencies: { skills: { "some-skill": "1.0.0" } },
          scripts: ["setup.sh"],
        },
      }),
    );

    expect(Object.keys(manifestOf(build)).sort()).toEqual(["name", "version"]);
  });

  test("treats a blank description as one that was never written", () => {
    const build = buildPlugin(skillset({ manifest: { ...MANIFEST, description: "   " } }));

    expect(Object.keys(manifestOf(build)).sort()).toEqual(["name", "version"]);
  });
});

describe("the instruction prose, which the plugin format has no slot for", () => {
  test("becomes a skill that Claude will actually load", () => {
    // Frontmatter is the whole difference between a skill and a markdown file nobody opens: the
    // Agent Skills spec fixes the portable fields, the declared name must match the directory or
    // the skill is never offered, and a description over 1024 characters is out of spec. All three
    // fail silently, with the file sitting on disk.
    const build = buildPlugin(skillset({ instructions: "always do the thing\n" }));

    const body = at(build, "skills/instructions/SKILL.md");
    const fields = frontmatter(body);
    expect([...fields.keys()].sort()).toEqual(["description", "name"]);
    expect(fields.get("name")).toBe("instructions");
    expect(body).toContain("always do the thing");
  });

  test("describes the skill with a trigger clause, which is what gets it offered at all", () => {
    // A description that only says what the skill *is* leaves the agent nothing to match a moment
    // against; the format asks for a `Use when` clause and this is the only thing that supplies one.
    const build = buildPlugin(skillset({ instructions: "body\n" }));

    const described = frontmatter(at(build, "skills/instructions/SKILL.md")).get(
      "description",
    ) as string;

    expect(JSON.parse(described)).toMatch(/Use when .*alpha/);
  });

  test("falls back to the whole generated description rather than truncating a long one", () => {
    // Cutting mid-sentence would leave a trigger clause that is not a trigger clause any more, so
    // the declared description is dropped entire when it will not fit.
    const build = buildPlugin(
      skillset({
        instructions: "body\n",
        manifest: { ...MANIFEST, description: "d".repeat(2000) },
      }),
    );

    const described = frontmatter(at(build, "skills/instructions/SKILL.md")).get(
      "description",
    ) as string;

    expect(described.length).toBeLessThanOrEqual(1024);
    expect(JSON.parse(described)).not.toContain("dddd");
    expect(JSON.parse(described)).toMatch(/Use when .*alpha/);
  });

  test("does not put a second full stop after a description that ends in punctuation", () => {
    const build = buildPlugin(
      skillset({ instructions: "body\n", manifest: { ...MANIFEST, description: "Ship it!" } }),
    );

    const described = frontmatter(at(build, "skills/instructions/SKILL.md")).get(
      "description",
    ) as string;

    expect(JSON.parse(described)).toContain("Ship it! Use when");
  });

  test("reports that the prose now loads on demand rather than always", () => {
    const build = buildPlugin(skillset({ instructions: "always do the thing\n" }));

    expect(noteCodes(build)).toEqual(["INSTRUCTIONS_BECAME_SKILL"]);
    expect(build.notes[0]?.message).toContain("skills/instructions/SKILL.md");
  });

  test("survives a description carrying the characters that would end a YAML value early", () => {
    // The description is a free string out of `nori.json` and lands inside a YAML block, so a colon,
    // a quote or a newline in it would otherwise truncate the value or break the document.
    const build = buildPlugin(
      skillset({
        instructions: "body\n",
        manifest: { ...MANIFEST, description: 'ships: "quotes", and\na newline' },
      }),
    );

    const described = frontmatter(at(build, "skills/instructions/SKILL.md")).get(
      "description",
    ) as string;

    expect(JSON.parse(described)).toContain('ships: "quotes", and\na newline');
  });

  test("resolves the conditionals in the prose, the same as anywhere else", () => {
    const build = buildPlugin(
      skillset({ instructions: "{{#claude}}\nfor claude\n{{else}}\nfor others\n{{/}}\n" }),
    );

    expect(at(build, "skills/instructions/SKILL.md")).toContain("for claude");
    expect(at(build, "skills/instructions/SKILL.md")).not.toContain("for others");
  });

  test("yields to a skill the skillset authored under the same name, and reports the loss", () => {
    // Matches the cache reader's own rule: the authored copy is the one that compiles.
    const build = buildPlugin(
      skillset({
        instructions: "prose that loses\n",
        skills: [skill("instructions", { "SKILL.md": "the authored one\n" })],
      }),
    );

    expect(at(build, "skills/instructions/SKILL.md")).toBe("the authored one\n");
    expect(noteCodes(build)).toEqual(["INSTRUCTIONS_DROPPED"]);
  });

  test("writes nothing and says nothing when there is no prose", () => {
    const build = buildPlugin(skillset({ skills: [skill("greet", { "SKILL.md": "hi\n" })] }));

    expect(paths(build)).not.toContain("skills/instructions/SKILL.md");
    expect(build.notes).toEqual([]);
  });
});

describe("what the path variables resolve to in a redistributable plugin", () => {
  test("points a skill at the plugin's own directory, not at the exporting machine", () => {
    const build = buildPlugin(
      skillset({ skills: [skill("greet", { "SKILL.md": "read {{skills_dir}}\n" })] }),
    );

    expect(at(build, "skills/greet/SKILL.md")).toBe("read ${CLAUDE_PLUGIN_ROOT}/skills\n");
  });

  test("resolves the subagents and commands directories against the plugin too", () => {
    const build = buildPlugin(
      skillset({
        skills: [skill("greet", { "SKILL.md": "{{subagents_dir}} {{commands_dir}}\n" })],
      }),
    );

    expect(at(build, "skills/greet/SKILL.md")).toBe(
      "${CLAUDE_PLUGIN_ROOT}/agents ${CLAUDE_PLUGIN_ROOT}/commands\n",
    );
  });

  test("hands a subagent the same plugin-rooted answer a skill gets", () => {
    const build = buildPlugin(
      skillset({ subagents: [subagent("checker", "in {{skills_dir}}\n")] }),
    );

    expect(at(build, "agents/checker.md")).toBe("in ${CLAUDE_PLUGIN_ROOT}/skills\n");
  });

  test("resolves the project directory to the variable Claude substitutes in a skill body", () => {
    const build = buildPlugin(
      skillset({ skills: [skill("greet", { "SKILL.md": "at {{project_dir}}\n" })] }),
    );

    expect(at(build, "skills/greet/SKILL.md")).toBe("at ${CLAUDE_PROJECT_DIR}\n");
  });

  test("answers nothing for the cache directory, which is not on the reader's machine", () => {
    const build = buildPlugin(
      skillset({ skills: [skill("greet", { "SKILL.md": "from {{skillsets_dir}}\n" })] }),
    );

    expect(at(build, "skills/greet/SKILL.md")).toBe("from \n");
    expect(noteCodes(build)).toEqual(["TEMPLATE_UNRESOLVED"]);
    expect(build.notes[0]?.message).toContain("skillsets_dir");
  });

  test("says which file an unresolved marker was found in, not merely that one was", () => {
    // Two files, one marker each: without the path a reader is told a variable went unanswered
    // somewhere in a plugin that may hold dozens of files.
    const build = buildPlugin(
      skillset({
        skills: [skill("greet", { "SKILL.md": "{{skillsets_dir}}\n" })],
        commands: [{ relative: "review.md", contents: "{{skills_dir}}\n" }],
      }),
    );

    const messages = build.notes.map((note) => note.message);

    expect(messages).toContainEqual(expect.stringContaining("skills/greet/SKILL.md"));
    expect(messages).toContainEqual(expect.stringContaining("commands/review.md"));
  });

  test("leaves a command's path marker unanswered, because Claude expands none there", () => {
    // Claude Code's substitution table covers skill and agent content but not `commands/`. A
    // `${CLAUDE_PLUGIN_ROOT}` written there would sit in the file as a literal that never resolves,
    // which reads as a resolved path and is not one.
    const build = buildPlugin(
      skillset({ commands: [{ relative: "review.md", contents: "read {{skills_dir}}\n" }] }),
    );

    expect(at(build, "commands/review.md")).toBe("read \n");
    expect(noteCodes(build)).toEqual(["TEMPLATE_UNRESOLVED"]);
    expect(build.notes[0]?.message).toContain("skills_dir");
  });
});

describe("compiling for exactly one agent", () => {
  test("keeps the branch written for Claude", () => {
    const build = buildPlugin(
      skillset({
        skills: [
          skill("greet", { "SKILL.md": "{{#claude}}\nfor claude\n{{else}}\nfor others\n{{/}}\n" }),
        ],
      }),
    );

    expect(at(build, "skills/greet/SKILL.md")).toBe("for claude\n");
  });

  test("drops a branch written for an agent that will never read this", () => {
    const build = buildPlugin(
      skillset({ skills: [skill("greet", { "SKILL.md": "keep\n{{#codex}}\ndrop\n{{/}}\n" })] }),
    );

    expect(at(build, "skills/greet/SKILL.md")).toBe("keep\n");
  });
});

describe("what a degraded skillset does to the build", () => {
  test("reports what the cache read had to say, rather than swallowing it", () => {
    const build = buildPlugin(
      skillset({ problems: ["skills/broken has no SKILL.md, so it was skipped"] }),
    );

    expect(noteCodes(build)).toEqual(["SKILLSET_DEGRADED"]);
    expect(build.notes[0]?.message).toContain("skills/broken has no SKILL.md");
  });

  test("still writes a manifest for a skillset that carries no content at all", () => {
    const build = buildPlugin(skillset());

    expect(paths(build)).toEqual([".claude-plugin/plugin.json"]);
  });
});
