import { describe, expect, test } from "vitest";

import {
  AGENT_NAMES,
  agentTargets,
  findAgent,
  unsupportedCapabilities,
  type AgentCapability,
  type AgentName,
  type AgentScope,
  type AgentTarget,
} from "./agents.js";

type Locations = Omit<AgentTarget, "name" | "displayName">;

const NAMES: Record<AgentName, string> = {
  claude: "Claude Code",
  codex: "Codex CLI",
  cursor: "Cursor",
  gemini: "Gemini CLI",
  copilot: "GitHub Copilot CLI",
  goose: "Goose",
  opencode: "OpenCode",
  kilo: "Kilo Code",
  cline: "Cline",
  droid: "Factory Droid",
  kimi: "Kimi Code CLI",
  pi: "Pi",
  antigravity: "Antigravity CLI",
};

const none = {
  subagentsDir: null,
  subagentFormat: null,
  commandsDir: null,
  mcpFile: null,
  hooksFile: null,
  statuslineFile: null,
} as const;

/**
 * Every location each agent is documented to read inside a repository.
 *
 * Keying by the agent-name union means adding a target is a compile error until someone states
 * where its output goes; typing the value as the whole row means a new *field* is a compile error
 * too, so the table cannot grow a path that nobody ever wrote down.
 */
const PROJECT: Record<AgentName, Locations> = {
  claude: {
    instructionFile: "CLAUDE.md",
    skillsDir: ".claude/skills",
    subagentsDir: ".claude/agents",
    subagentFormat: "markdown",
    commandsDir: ".claude/commands",
    mcpFile: ".mcp.json",
    hooksFile: ".claude/settings.json",
    statuslineFile: ".claude/settings.json",
  },
  codex: {
    instructionFile: "AGENTS.md",
    skillsDir: ".agents/skills",
    subagentsDir: ".codex/agents",
    subagentFormat: "toml",
    commandsDir: null,
    mcpFile: ".codex/config.toml",
    hooksFile: ".codex/hooks.json",
    statuslineFile: null,
  },
  cursor: {
    instructionFile: "AGENTS.md",
    skillsDir: ".cursor/skills",
    subagentsDir: ".cursor/agents",
    subagentFormat: "markdown",
    commandsDir: null,
    mcpFile: ".cursor/mcp.json",
    hooksFile: ".cursor/hooks.json",
    statuslineFile: null,
  },
  gemini: { ...none, instructionFile: "GEMINI.md", skillsDir: ".gemini/skills" },
  copilot: {
    ...none,
    instructionFile: ".github/copilot-instructions.md",
    skillsDir: ".github/skills",
  },
  goose: { ...none, instructionFile: "AGENTS.md", skillsDir: null },
  opencode: { ...none, instructionFile: "AGENTS.md", skillsDir: ".opencode/skills" },
  kilo: { ...none, instructionFile: "AGENTS.md", skillsDir: null },
  cline: { ...none, instructionFile: "AGENTS.md", skillsDir: null },
  droid: { ...none, instructionFile: "AGENTS.md", skillsDir: ".factory/skills" },
  kimi: { ...none, instructionFile: "AGENTS.md", skillsDir: null },
  pi: { ...none, instructionFile: "AGENTS.md", skillsDir: ".pi/skills" },
  antigravity: { ...none, instructionFile: "AGENTS.md", skillsDir: ".agents/skills" },
};

/**
 * Where each agent reads its user-level, machine-wide configuration, relative to the home folder.
 * Most agents read the cross-vendor `~/.agents/skills`, so skills there are shared rather than
 * copied once per agent. Antigravity does not read `~/.agents/skills`.
 */
const HOME: Record<AgentName, Locations> = {
  claude: {
    instructionFile: ".claude/CLAUDE.md",
    skillsDir: ".claude/skills",
    subagentsDir: ".claude/agents",
    subagentFormat: "markdown",
    commandsDir: ".claude/commands",
    mcpFile: null,
    hooksFile: ".claude/settings.json",
    statuslineFile: ".claude/settings.json",
  },
  codex: {
    instructionFile: ".codex/AGENTS.md",
    skillsDir: ".agents/skills",
    subagentsDir: ".codex/agents",
    subagentFormat: "toml",
    commandsDir: ".codex/prompts",
    mcpFile: ".codex/config.toml",
    hooksFile: ".codex/hooks.json",
    statuslineFile: null,
  },
  cursor: {
    instructionFile: null,
    skillsDir: ".agents/skills",
    subagentsDir: ".cursor/agents",
    subagentFormat: "markdown",
    commandsDir: null,
    mcpFile: ".cursor/mcp.json",
    hooksFile: ".cursor/hooks.json",
    statuslineFile: null,
  },
  gemini: {
    ...none,
    instructionFile: ".gemini/GEMINI.md",
    skillsDir: ".agents/skills",
    subagentsDir: ".gemini/agents",
    subagentFormat: "markdown",
  },
  copilot: {
    ...none,
    instructionFile: ".copilot/copilot-instructions.md",
    skillsDir: ".agents/skills",
  },
  goose: {
    ...none,
    instructionFile: ".config/goose/AGENTS.md",
    skillsDir: ".agents/skills",
    subagentsDir: ".agents/agents",
    subagentFormat: "markdown",
  },
  opencode: {
    ...none,
    instructionFile: ".config/opencode/AGENTS.md",
    skillsDir: ".agents/skills",
    commandsDir: ".config/opencode/commands",
  },
  kilo: {
    ...none,
    instructionFile: null,
    skillsDir: ".agents/skills",
    commandsDir: ".config/kilo/commands",
  },
  cline: { ...none, instructionFile: ".cline/rules/AGENTS.md", skillsDir: ".agents/skills" },
  droid: {
    ...none,
    instructionFile: ".factory/AGENTS.md",
    skillsDir: ".agents/skills",
    subagentsDir: ".factory/droids",
    subagentFormat: "markdown",
  },
  kimi: {
    ...none,
    instructionFile: ".kimi-code/AGENTS.md",
    skillsDir: ".agents/skills",
    subagentsDir: ".agents/agents",
    subagentFormat: "markdown",
  },
  pi: {
    ...none,
    instructionFile: ".pi/agent/AGENTS.md",
    skillsDir: ".agents/skills",
    commandsDir: ".pi/agent/prompts",
  },
  antigravity: {
    ...none,
    instructionFile: ".gemini/GEMINI.md",
    skillsDir: ".gemini/config/skills",
  },
};

const DOCUMENTED: Record<AgentScope, Record<AgentName, Locations>> = {
  project: PROJECT,
  home: HOME,
};

const target = (name: AgentName, scope: AgentScope = "project"): AgentTarget => {
  const found = findAgent(name, scope);
  if (found === undefined) {
    throw new Error(`no target registered for ${name}`);
  }
  return found;
};

describe("agent targets", () => {
  test.each(
    AGENT_NAMES.flatMap((name) =>
      (["project", "home"] as const).map((scope): [AgentName, AgentScope] => [name, scope]),
    ),
  )("%s resolves to the %s locations that agent documents", (name, scope) => {
    expect(target(name, scope)).toEqual({
      name,
      displayName: NAMES[name],
      ...DOCUMENTED[scope][name],
    });
  });

  test.each(["skillsDir", "subagentsDir", "commandsDir"] as const)(
    "no two agents compile their %s into the same repository directory unless both read it",
    (slot) => {
      const used = agentTargets("project")
        .map((each) => each[slot])
        .filter((dir): dir is string => dir !== null)
        .filter((dir) => !(slot === "skillsDir" && dir === ".agents/skills"));

      expect(new Set(used).size).toBe(used.length);
    },
  );

  test("only Codex and Antigravity share the cross-vendor .agents/skills inside a repository", () => {
    const sharers = agentTargets("project")
      .filter((each) => each.skillsDir === ".agents/skills")
      .map((each) => each.name)
      .sort();

    expect(sharers).toEqual(["antigravity", "codex"]);
  });

  test("an unregistered name resolves to no target at all", () => {
    expect(findAgent("not-a-real-agent")).toBeUndefined();
  });
});

describe("capability gaps", () => {
  /**
   * Spelled out per agent rather than re-derived from the row, so the assertion cannot agree with
   * a table that is wrong.
   */
  const EXPECTED_GAPS: Record<AgentName, Array<AgentCapability>> = {
    claude: [],
    codex: ["commands", "statusline"],
    cursor: ["commands", "statusline"],
    gemini: ["subagents", "commands", "mcp", "hooks", "statusline"],
    copilot: ["subagents", "commands", "mcp", "hooks", "statusline"],
    goose: ["skills", "subagents", "commands", "mcp", "hooks", "statusline"],
    opencode: ["subagents", "commands", "mcp", "hooks", "statusline"],
    kilo: ["skills", "subagents", "commands", "mcp", "hooks", "statusline"],
    cline: ["skills", "subagents", "commands", "mcp", "hooks", "statusline"],
    droid: ["subagents", "commands", "mcp", "hooks", "statusline"],
    kimi: ["skills", "subagents", "commands", "mcp", "hooks", "statusline"],
    pi: ["subagents", "commands", "mcp", "hooks", "statusline"],
    antigravity: ["subagents", "commands", "mcp", "hooks", "statusline"],
  };

  test.each(AGENT_NAMES)("%s reports exactly the capabilities it has nowhere to write", (name) => {
    expect([...unsupportedCapabilities(target(name))].sort()).toEqual(
      [...EXPECTED_GAPS[name]].sort(),
    );
  });

  test("an agent with no user-level instruction file says so in the home folder", () => {
    expect(unsupportedCapabilities(target("cursor", "home"))).toContain("instructions");
    expect(unsupportedCapabilities(target("kilo", "home"))).toContain("instructions");
    expect(unsupportedCapabilities(target("codex", "home"))).not.toContain("instructions");
  });

  test("the home folder has its own gaps, such as Codex's user-level prompts", () => {
    expect(unsupportedCapabilities(target("codex", "home"))).not.toContain("commands");
    expect(unsupportedCapabilities(target("claude", "home"))).toContain("mcp");
  });
});
