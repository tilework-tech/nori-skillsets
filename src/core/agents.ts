export const AGENT_NAMES = ["claude", "codex", "cursor"] as const;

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
  instructionFile: string;
  skillsDir: string | null;
  subagentsDir: string | null;
  subagentFormat: SubagentFormat | null;
  commandsDir: string | null;
  mcpFile: string | null;
  hooksFile: string | null;
  statuslineFile: string | null;
};

/**
 * The three targets spec §6.6 names as priority, as their vendor documentation described them on
 * 2026-08-16. Antigravity and Grok are deferred by spec §11; RESEARCH-NOTES.md records what they
 * read, so adding them here is transcription rather than research.
 *
 * Claude is the one agent that does not read `AGENTS.md` — its documentation says so outright — so
 * the instruction filename is a real per-agent difference rather than a cosmetic one.
 */
const TARGETS: ReadonlyArray<AgentTarget> = [
  {
    // Hooks and the statusline are two keys in one file here, which spec §6.3 says must be merged
    // key-by-key rather than overwritten. The table cannot express that; the compiler must.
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
  {
    // Codex takes skills from the cross-vendor `.agents/` tree rather than a `.codex/` one, and
    // its project scope carries no custom prompts — upstream calls that "not planned".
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
  {
    // Cursor's own rules format is `.mdc`, so the plain-markdown route is a root `AGENTS.md`.
    // Its slash commands were migrated into skills, leaving no command directory to write to.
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
];

export const agentTargets = (): ReadonlyArray<AgentTarget> => TARGETS;

export const findAgent = (name: string): AgentTarget | undefined =>
  TARGETS.find((target) => target.name === name);

const LOCATIONS: Record<AgentCapability, (target: AgentTarget) => string | null> = {
  skills: (target) => target.skillsDir,
  subagents: (target) => target.subagentsDir,
  commands: (target) => target.commandsDir,
  mcp: (target) => target.mcpFile,
  hooks: (target) => target.hooksFile,
  statusline: (target) => target.statuslineFile,
};

/**
 * What this target cannot hold, derived from the row rather than declared alongside it.
 *
 * Deriving is what keeps the answer honest: there is no second list to forget to update, so a
 * capability can never claim support the table does not actually provide a location for.
 */
export const unsupportedCapabilities = (target: AgentTarget): Array<AgentCapability> =>
  AGENT_CAPABILITIES.filter((capability) => LOCATIONS[capability](target) === null);
