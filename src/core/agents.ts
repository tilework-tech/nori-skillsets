import os from "node:os";
import path from "node:path";

export const AGENT_NAMES = [
  "claude",
  "codex",
  "cursor",
  "gemini",
  "copilot",
  "goose",
  "opencode",
  "kilo",
  "cline",
  "droid",
  "kimi",
  "pi",
  "antigravity",
] as const;

export type AgentName = (typeof AGENT_NAMES)[number];

/** Used when nobody has chosen a target, matching what most users of the v1 client had. */
export const DEFAULT_AGENT: AgentName = "claude";

/** On-disk shape of a subagent. Codex reads TOML where the others read markdown. */
export type SubagentFormat = "markdown" | "toml";

export const AGENT_CAPABILITIES = [
  "skills",
  "subagents",
  "commands",
  "mcp",
  "hooks",
  "statusline",
  "instructions",
] as const;

export type AgentCapability = (typeof AGENT_CAPABILITIES)[number];

/**
 * Where one agent reads its configuration from, relative to the root of a project.
 *
 * A `null` location means the agent has no such concept, not that nobody has filled it in. That
 * distinction is the point of the table: spec §6.6 requires compilation to report what a target
 * cannot hold, and a plausible-looking path for a directory the agent never opens is exactly the
 * silent degradation it forbids.
 */
export type AgentTarget = {
  name: AgentName;
  displayName: string;
  /** Null when the agent has no instruction file at this scope (Cursor keeps user rules in its settings). */
  instructionFile: string | null;
  skillsDir: string | null;
  subagentsDir: string | null;
  subagentFormat: SubagentFormat | null;
  commandsDir: string | null;
  mcpFile: string | null;
  hooksFile: string | null;
  statuslineFile: string | null;
};

/**
 * Where a compile writes. `project` is a repository someone works in. `home` is the user's home
 * folder, where agents read their machine-wide configuration, so a stack compiled there reaches
 * every repository on the machine.
 */
export type AgentScope = "project" | "home";

type Locations = Omit<AgentTarget, "name" | "displayName">;

type AgentRow = { name: AgentName; displayName: string; project: Locations; home: Locations };

const none = {
  subagentsDir: null,
  subagentFormat: null,
  commandsDir: null,
  mcpFile: null,
  hooksFile: null,
  statuslineFile: null,
} as const;

/**
 * Each agent's documented locations, as their vendor documentation described them on 2026-11-17.
 *
 * Claude is the one agent that does not read `AGENTS.md` — its documentation says so outright — so
 * the instruction filename is a real per-agent difference rather than a cosmetic one.
 *
 * In the home folder every agent but Claude and Antigravity reads the cross-vendor
 * `~/.agents/skills`, so skills land there once rather than once per agent. Subagent and command
 * locations are filled in only where the agent reads the markdown nori-skillsets writes; Gemini
 * commands are TOML, Copilot agents need an `.agent.md` suffix, and OpenCode and Kilo agents use
 * their own frontmatter.
 */
const ROWS: ReadonlyArray<AgentRow> = [
  {
    // Hooks and the statusline are two keys in one file here, which spec §6.3 says must be merged
    // key-by-key rather than overwritten. The table cannot express that; the compiler must.
    name: "claude",
    displayName: "Claude Code",
    project: {
      instructionFile: "CLAUDE.md",
      skillsDir: ".claude/skills",
      subagentsDir: ".claude/agents",
      subagentFormat: "markdown",
      commandsDir: ".claude/commands",
      mcpFile: ".mcp.json",
      hooksFile: ".claude/settings.json",
      statuslineFile: ".claude/settings.json",
    },
    // User-level MCP servers live in ~/.claude.json beside Claude's own state.
    home: {
      instructionFile: ".claude/CLAUDE.md",
      skillsDir: ".claude/skills",
      subagentsDir: ".claude/agents",
      subagentFormat: "markdown",
      commandsDir: ".claude/commands",
      mcpFile: null,
      hooksFile: ".claude/settings.json",
      statuslineFile: ".claude/settings.json",
    },
  },
  {
    // Codex takes skills from the cross-vendor `.agents/` tree rather than a `.codex/` one, and
    // its project scope carries no custom prompts — upstream calls that "not planned".
    name: "codex",
    displayName: "Codex CLI",
    project: {
      instructionFile: "AGENTS.md",
      skillsDir: ".agents/skills",
      subagentsDir: ".codex/agents",
      subagentFormat: "toml",
      commandsDir: null,
      mcpFile: ".codex/config.toml",
      hooksFile: ".codex/hooks.json",
      statuslineFile: null,
    },
    home: {
      instructionFile: ".codex/AGENTS.md",
      skillsDir: ".agents/skills",
      subagentsDir: ".codex/agents",
      subagentFormat: "toml",
      commandsDir: ".codex/prompts",
      mcpFile: ".codex/config.toml",
      hooksFile: ".codex/hooks.json",
      statuslineFile: null,
    },
  },
  {
    // Cursor's own rules format is `.mdc`, so the plain-markdown route is a root `AGENTS.md`.
    // Its slash commands were migrated into skills, leaving no command directory to write to.
    name: "cursor",
    displayName: "Cursor",
    project: {
      instructionFile: "AGENTS.md",
      skillsDir: ".cursor/skills",
      subagentsDir: ".cursor/agents",
      subagentFormat: "markdown",
      commandsDir: null,
      mcpFile: ".cursor/mcp.json",
      hooksFile: ".cursor/hooks.json",
      statuslineFile: null,
    },
    home: {
      instructionFile: null,
      skillsDir: ".agents/skills",
      subagentsDir: ".cursor/agents",
      subagentFormat: "markdown",
      commandsDir: null,
      mcpFile: ".cursor/mcp.json",
      hooksFile: ".cursor/hooks.json",
      statuslineFile: null,
    },
  },
  {
    name: "gemini",
    displayName: "Gemini CLI",
    project: { ...none, instructionFile: "GEMINI.md", skillsDir: ".gemini/skills" },
    home: {
      ...none,
      instructionFile: ".gemini/GEMINI.md",
      skillsDir: ".agents/skills",
      subagentsDir: ".gemini/agents",
      subagentFormat: "markdown",
    },
  },
  {
    name: "copilot",
    displayName: "GitHub Copilot CLI",
    project: {
      ...none,
      instructionFile: ".github/copilot-instructions.md",
      skillsDir: ".github/skills",
    },
    home: {
      ...none,
      instructionFile: ".copilot/copilot-instructions.md",
      skillsDir: ".agents/skills",
    },
  },
  {
    name: "goose",
    displayName: "Goose",
    project: { ...none, instructionFile: "AGENTS.md", skillsDir: null },
    home: {
      ...none,
      instructionFile: ".config/goose/AGENTS.md",
      skillsDir: ".agents/skills",
      subagentsDir: ".agents/agents",
      subagentFormat: "markdown",
    },
  },
  {
    name: "opencode",
    displayName: "OpenCode",
    project: { ...none, instructionFile: "AGENTS.md", skillsDir: ".opencode/skills" },
    home: {
      ...none,
      instructionFile: ".config/opencode/AGENTS.md",
      skillsDir: ".agents/skills",
      commandsDir: ".config/opencode/commands",
    },
  },
  {
    // Kilo's user-level instructions are a key in ~/.config/kilo/kilo.jsonc, not a file.
    name: "kilo",
    displayName: "Kilo Code",
    project: { ...none, instructionFile: "AGENTS.md", skillsDir: null },
    home: {
      ...none,
      instructionFile: null,
      skillsDir: ".agents/skills",
      commandsDir: ".config/kilo/commands",
    },
  },
  {
    name: "cline",
    displayName: "Cline",
    project: { ...none, instructionFile: "AGENTS.md", skillsDir: null },
    home: { ...none, instructionFile: ".cline/rules/AGENTS.md", skillsDir: ".agents/skills" },
  },
  {
    // ~/.factory/AGENTS.md is where the v1 client wrote; Factory documents the folder, not the name.
    name: "droid",
    displayName: "Factory Droid",
    project: { ...none, instructionFile: "AGENTS.md", skillsDir: ".factory/skills" },
    home: {
      ...none,
      instructionFile: ".factory/AGENTS.md",
      skillsDir: ".agents/skills",
      subagentsDir: ".factory/droids",
      subagentFormat: "markdown",
    },
  },
  {
    name: "kimi",
    displayName: "Kimi Code CLI",
    project: { ...none, instructionFile: "AGENTS.md", skillsDir: null },
    home: {
      ...none,
      instructionFile: ".kimi-code/AGENTS.md",
      skillsDir: ".agents/skills",
      subagentsDir: ".agents/agents",
      subagentFormat: "markdown",
    },
  },
  {
    name: "pi",
    displayName: "Pi",
    project: { ...none, instructionFile: "AGENTS.md", skillsDir: ".pi/skills" },
    home: {
      ...none,
      instructionFile: ".pi/agent/AGENTS.md",
      skillsDir: ".agents/skills",
      commandsDir: ".pi/agent/prompts",
    },
  },
  {
    // Antigravity (`agy`) walks up to the git root reading AGENTS.md/GEMINI.md and `.agents/skills`,
    // and ignores `.gemini/skills`. In the home folder it reads `~/.gemini/config/`, not
    // `~/.agents/skills`. Subagents and `mcp_config.json` stay gaps until their formats are
    // verified against agy. Source: antigravity.google/docs/customization-discovery.
    name: "antigravity",
    displayName: "Antigravity CLI",
    project: { ...none, instructionFile: "AGENTS.md", skillsDir: ".agents/skills" },
    // Home instructions share Gemini's `~/.gemini/GEMINI.md`, which agy also reads, so a home
    // compiled for both agents gets one block per layer instead of loading every rule twice.
    home: {
      ...none,
      instructionFile: ".gemini/GEMINI.md",
      skillsDir: ".gemini/config/skills",
    },
  },
];

const TARGETS: Record<AgentScope, ReadonlyArray<AgentTarget>> = {
  project: ROWS.map(({ name, displayName, project }) => ({ name, displayName, ...project })),
  home: ROWS.map(({ name, displayName, home }) => ({ name, displayName, ...home })),
};

/** The scope a compile into `root` writes for: the home folder, or a repository. */
export const scopeOf = (root: string, env: NodeJS.ProcessEnv): AgentScope => {
  const home = env.HOME ?? os.homedir();
  return path.resolve(root) === path.resolve(home) ? "home" : "project";
};

export const agentTargets = (scope: AgentScope = "project"): ReadonlyArray<AgentTarget> =>
  TARGETS[scope];

export const findAgent = (name: string, scope: AgentScope = "project"): AgentTarget | undefined =>
  TARGETS[scope].find((target) => target.name === name);

const LOCATIONS: Record<AgentCapability, (target: AgentTarget) => string | null> = {
  skills: (target) => target.skillsDir,
  subagents: (target) => target.subagentsDir,
  commands: (target) => target.commandsDir,
  mcp: (target) => target.mcpFile,
  hooks: (target) => target.hooksFile,
  statusline: (target) => target.statuslineFile,
  instructions: (target) => target.instructionFile,
};

/**
 * What this target cannot hold, derived from the row rather than declared alongside it.
 *
 * Deriving is what keeps the answer honest: there is no second list to forget to update, so a
 * capability can never claim support the table does not actually provide a location for.
 */
export const unsupportedCapabilities = (target: AgentTarget): Array<AgentCapability> =>
  AGENT_CAPABILITIES.filter((capability) => LOCATIONS[capability](target) === null);
