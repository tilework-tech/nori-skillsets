import { describe, expect, test } from "vitest";

import { expandTemplate } from "./template.js";
import type { AgentName } from "./agents.js";

/** The text a template expands to for one audience, discarding the report. */
const expanded = (
  text: string,
  audience: Array<AgentName>,
  variables: Record<string, string> = {},
): string => expandTemplate({ text, audience: new Set(audience), variables }).text;

/** What a template expansion had to say for itself. */
const problems = (
  text: string,
  audience: Array<AgentName>,
  variables: Record<string, string> = {},
): Array<string> => expandTemplate({ text, audience: new Set(audience), variables }).problems;

describe("a block conditional naming one agent", () => {
  test("keeps the branch that matches, dropping the others and its own tag lines", () => {
    // A tag on its own line is structure, not content: leaving the line behind would put a stray
    // blank in the middle of an instruction file for every conditional the author wrote.
    const text = "before\n{{#claude}}\nfor claude\n{{else codex}}\nfor codex\n{{/}}\nafter\n";

    expect(expanded(text, ["claude"])).toBe("before\nfor claude\nafter\n");
  });

  test("keeps nothing at all when no branch matches and there is no fallback", () => {
    expect(expanded("x\n{{#claude}}\nonly claude\n{{/}}\ny\n", ["codex"])).toBe("x\ny\n");
  });

  test("falls back to the branch that names nobody", () => {
    const text = "{{#claude}}\nclaude\n{{else}}\neverybody else\n{{/}}\n";

    expect(expanded(text, ["cursor"])).toBe("everybody else\n");
  });

  test("inverts when the tag is negated", () => {
    expect(expanded("{{^claude}}\nnot claude\n{{/}}\n", ["codex"])).toBe("not claude\n");
    expect(expanded("{{^claude}}\nnot claude\n{{/}}\n", ["claude"])).toBe("");
  });
});

describe("an inline conditional inside a sentence", () => {
  test("substitutes the matching variant in place", () => {
    const text = "Track work with {{claude TaskCreate}}{{codex update_plan}} before starting.\n";

    expect(expanded(text, ["codex"])).toBe("Track work with update_plan before starting.\n");
  });

  test("leaves no doubled space behind when nothing matches", () => {
    const text = "Track work with {{claude TaskCreate}} before starting.\n";

    expect(expanded(text, ["codex"])).toBe("Track work with before starting.\n");
  });

  test("takes the first variant when the audience matches more than one", () => {
    // A file with two readers can match two variants at once. Source order decides, so the result
    // is the same on every machine rather than depending on how the agent list was sorted.
    const text = "Use {{claude TaskCreate}}{{codex update_plan}}.\n";

    expect(expanded(text, ["claude", "codex"])).toBe("Use TaskCreate.\n");
  });
});

describe("a tag wrapped in backticks", () => {
  test("survives as literal text, so a skillset can document this syntax", () => {
    const text = "Write `{{skills_dir}}` to name the skills directory.\n";

    expect(expanded(text, ["claude"], { skills_dir: "/tmp/p/.claude/skills" })).toBe(text);
  });

  test("is the only escape, so a tag inside a code fence is still expanded", () => {
    // Every template engine that runs before the markdown parser has this property; Jekyll's is the
    // one people file bugs about. Making it deliberate and documented beats making it surprising:
    // published skillsets put runnable commands in fences and expect the paths in them to resolve.
    const text = "```sh\nls {{skills_dir}}\n```\n";

    expect(expanded(text, ["claude"], { skills_dir: "/tmp/p/.claude/skills" })).toBe(
      "```sh\nls /tmp/p/.claude/skills\n```\n",
    );
  });
});

describe("the path variables", () => {
  test("are substituted wherever they appear", () => {
    const text = "skills {{skills_dir}} subagents {{subagents_dir}} commands {{commands_dir}}\n";

    expect(
      expanded(text, ["claude"], {
        skills_dir: "/p/.claude/skills",
        subagents_dir: "/p/.claude/agents",
        commands_dir: "/p/.claude/commands",
      }),
    ).toBe("skills /p/.claude/skills subagents /p/.claude/agents commands /p/.claude/commands\n");
  });
});

describe("a variable the target has no location for", () => {
  test("expands to nothing rather than to a plausible path the agent never reads", () => {
    expect(expanded("commands live in {{commands_dir}}.\n", ["codex"])).toBe(
      "commands live in .\n",
    );
  });

  test("says so, because a silent gap is the one thing target selection forbids", () => {
    expect(problems("commands live in {{commands_dir}}.\n", ["codex"]).join("\n")).toContain(
      "commands_dir",
    );
  });

  test("says nothing when the skillset never asked for it", () => {
    expect(problems("no variables here\n", ["codex"])).toEqual([]);
  });
});

describe("a tag naming something that is not an agent", () => {
  test("is left exactly as it was written", () => {
    // Deleting text nobody recognised is a silent mutation of what the agent reads. A skillset
    // discussing `{{#some-future-agent}}` keeps its prose intact.
    const text = "{{#some-future-agent}}\nkeep me\n{{/}}\n";

    expect(expanded(text, ["claude"])).toBe(text);
  });
});

describe("a conditional the author never closed", () => {
  test("is left as literal text and named, rather than swallowing the rest of the file", () => {
    const text = "before\n{{#cursor}}\ninside\n";

    const result = expandTemplate({
      text,
      audience: new Set<AgentName>(["claude"]),
      variables: {},
    });

    expect(result.text).toBe(text);
    expect(result.problems.join("\n")).toContain("{{#cursor}}");
  });
});

describe("a conditional the author never closed, wrapped around one they did", () => {
  test("keeps the inner section's text instead of deleting it", () => {
    // The unclosed section is emitted verbatim, so everything inside it — including a nested
    // conditional that *is* closed — has to come back out. Losing it would delete text the audience
    // was entitled to, on an authoring typo, which is exactly when nobody is looking.
    const text = "{{#claude}}\nouter line\n{{#codex}}\ninner line\n{{/codex}}\ntail line\n";

    const result = expandTemplate({ text, audience: new Set<AgentName>(["codex"]), variables: {} });

    expect(result.text).toBe(text);
  });
});

describe("a variable whose value contains a regular-expression replacement token", () => {
  test("is substituted literally, because a path is data and not a pattern", () => {
    // A project directory may legitimately be named `p$&6`. Passing a value as the replacement
    // *string* makes `$&`, `` $` ``, `$'` and `$1` expand against the match — the v1 client had
    // exactly this bug in its instruction-file writer, where it grew the file on every install.
    expect(
      expanded("skills live in {{skills_dir}}.\n", ["claude"], { skills_dir: "/tmp/p$&6" }),
    ).toBe("skills live in /tmp/p$&6.\n");
  });
});
