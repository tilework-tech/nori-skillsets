import { describe, expect, test } from "vitest";

import {
  AGENT_NAMES,
  agentTargets,
  findAgent,
  unsupportedCapabilities,
  type AgentCapability,
  type AgentName,
  type AgentTarget,
} from "./agents.js";

/**
 * Every location each agent is documented to read, as of 2026-08-16.
 *
 * Two properties are wanted here, and both come from the type rather than the assertions. Keying
 * by the agent-name union means adding a target is a compile error until someone states where its
 * output goes; typing the value as the whole row means a new *field* is a compile error too, so
 * the table cannot grow a path that nobody ever wrote down.
 */
const DOCUMENTED: Record<AgentName, AgentTarget> = {
  claude: {
    name: "claude",
    displayName: "Claude Code",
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
    name: "codex",
    displayName: "Codex CLI",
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
    name: "cursor",
    displayName: "Cursor",
    instructionFile: "AGENTS.md",
    skillsDir: ".cursor/skills",
    subagentsDir: ".cursor/agents",
    subagentFormat: "markdown",
    commandsDir: null,
    mcpFile: ".cursor/mcp.json",
    hooksFile: ".cursor/hooks.json",
    statuslineFile: null,
  },
};

const target = (name: AgentName): AgentTarget => {
  const found = findAgent(name);
  if (found === undefined) {
    throw new Error(`no target registered for ${name}`);
  }
  return found;
};

describe("agent targets", () => {
  test.each(AGENT_NAMES)("%s resolves to the locations that agent documents", (name) => {
    expect(target(name)).toEqual(DOCUMENTED[name]);
  });

  test.each(["skillsDir", "subagentsDir", "commandsDir"] as const)(
    "no two agents compile their %s into the same directory",
    (slot) => {
      const used = agentTargets()
        .map((each) => each[slot])
        .filter((dir): dir is string => dir !== null);

      expect(new Set(used).size).toBe(used.length);
    },
  );

  test("an unregistered name resolves to no target at all", () => {
    expect(findAgent("gemini")).toBeUndefined();
  });
});

describe("capability gaps", () => {
  /**
   * Spelled out per agent rather than re-derived from the row, so the assertion cannot agree with
   * a table that is wrong: restating the field-to-capability rule the implementation uses would
   * pass for any self-consistent set of paths.
   */
  const EXPECTED_GAPS: Record<AgentName, Array<AgentCapability>> = {
    claude: [],
    codex: ["commands", "statusline"],
    cursor: ["commands", "statusline"],
  };

  test.each(AGENT_NAMES)("%s reports exactly the capabilities it has nowhere to write", (name) => {
    // This is what stops the compiler emitting files an agent never reads, which is the bug spec
    // §6.6 forbids and the v1 client shipped.
    expect(unsupportedCapabilities(target(name))).toEqual(EXPECTED_GAPS[name]);
  });
});
