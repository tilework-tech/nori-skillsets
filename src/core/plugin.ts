/**
 * Compiling one skillset into the file set a Claude Code plugin is made of.
 *
 * This is spec §6.8 — "a skillset should also be installable directly as a Claude plugin, as a
 * separate distribution path. Layering does not apply in that mode." Layering not applying is what
 * makes this a different module rather than a target in {@link compile}: there is no stack, so no
 * selection, no collision resolution and no compiled manifest, and the output directory is one nori
 * creates outright rather than one it co-owns with a user.
 *
 * Nothing here touches the filesystem. The one caller that writes is `commands/export.ts`.
 *
 * Two facts about the plugin format decide most of what follows, both verified against Claude Code
 * v2.1.233 rather than read off a page:
 *
 * - **Components live at the plugin root.** Only `plugin.json` goes under `.claude-plugin/`, and
 *   `claude plugin validate` does *not* catch the misnesting — a plugin with its components in the
 *   wrong place validates clean, installs, reports success and is never read.
 * - **There is no slot for instruction prose.** A `CLAUDE.md` at the plugin root is documented as
 *   not loaded, and draws a validator warning that fails `--strict`. The documented way to ship
 *   prose is a skill, so that is what the prose becomes — and because a skill loads on demand where
 *   an instruction file is always in context, the change is reported every time.
 */

import type { AgentName } from "./agents.js";
import type { Manifest } from "./manifest.js";
import type { Skillset, SkillsetFile, SkillsetUnit } from "./skillset.js";
import { expandTemplate, type TemplateVariable } from "./template.js";

/** Where the manifest goes. Everything else goes at the root, and this is the whole exception. */
const MANIFEST_PATH = ".claude-plugin/plugin.json";

/** The directory names Claude scans by default, which is why none of them is declared. */
const SKILLS_DIR = "skills";
const AGENTS_DIR = "agents";
const COMMANDS_DIR = "commands";

/** The name the instruction prose is shipped under, and the command segment an agent sees. */
const INSTRUCTIONS_SKILL = "instructions";

/** The one file a subagent contributes. No reader opens a directory of subagent files. */
const SUBAGENT_ENTRY = "SUBAGENT.md";

/** What a skill or agent body may say about where it was installed. */
const PLUGIN_ROOT = "${CLAUDE_PLUGIN_ROOT}";
const PROJECT_DIR = "${CLAUDE_PROJECT_DIR}";

/**
 * The Agent Skills bound on a description. Over it, the skill sits on disk and is never offered.
 *
 * Measured against the *encoded* description rather than the bare text, which is conservative by
 * however many characters the escaping adds — the bound is on what a reader sees, and staying under
 * it by a margin costs nothing where exceeding it costs the whole skill.
 */
const MAX_DESCRIPTION = 1024;

/** A plugin is read by exactly one agent, so every conditional resolves against that one. */
const AUDIENCE: ReadonlySet<AgentName> = new Set<AgentName>(["claude"]);

export type PluginFile = { path: string; contents: string };

export type PluginNoteCode =
  | "SKILLSET_DEGRADED"
  | "TEMPLATE_UNRESOLVED"
  | "SUBAGENT_FILE_DROPPED"
  | "INSTRUCTIONS_BECAME_SKILL"
  | "INSTRUCTIONS_DROPPED";

/**
 * Something a reader has to be told about the plugin they are getting.
 *
 * Carries a code as well as prose for the same reason a failure does: the message is for a person
 * and may be reworded, while the code is what a caller — and a test — can hold the build to.
 */
export type PluginNote = { code: PluginNoteCode; message: string };

export type PluginBuild = { files: Array<PluginFile>; notes: Array<PluginNote> };

/**
 * What a skill or agent body may be told, as the placeholders Claude substitutes at load.
 *
 * Absolute paths would be wrong here in a way they are not in a project compile: a plugin is
 * redistributable, so a path naming the exporting machine is a path the reader does not have.
 * `skillsets_dir` is deliberately absent for exactly that reason — it names `~/.nori/skillsets` on
 * a machine the reader has never seen — and its absence is what makes the template layer report it.
 */
const PLUGIN_VARIABLES: Readonly<Partial<Record<TemplateVariable, string>>> = {
  skills_dir: `${PLUGIN_ROOT}/${SKILLS_DIR}`,
  subagents_dir: `${PLUGIN_ROOT}/${AGENTS_DIR}`,
  commands_dir: `${PLUGIN_ROOT}/${COMMANDS_DIR}`,
  project_dir: PROJECT_DIR,
};

/**
 * What a *command* body may be told, which is nothing.
 *
 * Claude Code's substitution table covers skill and agent content, hook and monitor commands, and
 * named MCP and LSP fields. `commands/` is not on it, so a `${CLAUDE_PLUGIN_ROOT}` written into one
 * would sit there as a literal nothing expands — a path that reads as resolved and is not. Leaving
 * the variables unanswered instead makes the template layer say so.
 */
const COMMAND_VARIABLES: Readonly<Partial<Record<TemplateVariable, string>>> = {};

const posix = (...parts: Array<string>): string => parts.join("/");

/** What the manifest says about itself, or nothing when what it says is blank. */
const declared = (value: string | undefined): string | undefined => {
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed === "" ? undefined : trimmed;
};

/** The `plugin.json` a manifest maps onto, carrying only what the manifest actually established. */
const pluginManifest = (name: string, manifest: Manifest): Record<string, unknown> => ({
  name,
  version: manifest.version,
  ...(declared(manifest.description) === undefined
    ? {}
    : { description: declared(manifest.description) }),
  // An object, and never a bare string: a string is a hard load error rather than a warning. Only
  // `name` is filled, because `owner` is one free-form string and inventing an `email` from it
  // would assert something the manifest never established.
  ...(manifest.owner === undefined ? {} : { author: { name: manifest.owner } }),
  ...(manifest.license === undefined ? {} : { license: manifest.license }),
  ...(manifest.keywords === undefined ? {} : { keywords: manifest.keywords }),
});

/**
 * The trigger description the instructions skill is offered by.
 *
 * The skillset's own description is the best available statement of what the prose is for, so it
 * leads; the `Use when` clause is what the Agent Skills format asks a description to end with. A
 * description that would exceed the format's bound falls back to the generated form whole, rather
 * than being cut mid-sentence into a trigger that reads as truncated.
 */
const instructionsDescription = (name: string, manifest: Manifest): string => {
  const trigger = `Use when working in a project that uses the ${name} skillset.`;
  const generated = `The instructions the ${name} skillset ships. ${trigger}`;
  const own = declared(manifest.description);
  if (own === undefined) {
    return generated;
  }
  // Only a sentence that ends in nothing gets a full stop, so a description already ending in one —
  // or in a question or an exclamation — is not given a second terminator.
  const composed = `${/[.!?]$/.test(own) ? own : `${own}.`} ${trigger}`;
  return JSON.stringify(composed).length > MAX_DESCRIPTION ? generated : composed;
};

/**
 * The instruction prose as a skill file.
 *
 * The description is JSON-encoded rather than written bare. It comes out of `nori.json`, where it is
 * a free string, and it lands inside a YAML block — so a colon, a quote or a newline in it would
 * otherwise end the value early or break the document. A JSON string is a YAML double-quoted scalar
 * for every character a description realistically carries, which makes the encoder already in the
 * standard library the right one; the residual gap is the C1 controls, which `JSON.stringify` leaves
 * raw and which YAML does not admit unescaped.
 */
const instructionsSkill = (name: string, manifest: Manifest, body: string): string =>
  [
    "---",
    `name: ${INSTRUCTIONS_SKILL}`,
    `description: ${JSON.stringify(instructionsDescription(name, manifest))}`,
    "---",
    "",
    body,
  ].join("\n");

export const buildPlugin = (skillset: Skillset): PluginBuild => {
  const files: Array<PluginFile> = [];
  const notes: Array<PluginNote> = [];

  for (const problem of skillset.problems) {
    notes.push({ code: "SKILLSET_DEGRADED", message: `${skillset.name}: ${problem}` });
  }

  /** Expands one file's text, attributing anything the expansion had to say to that path. */
  const expand = (
    path: string,
    text: string,
    variables: Readonly<Partial<Record<TemplateVariable, string>>>,
  ): string => {
    const expanded = expandTemplate({ text, audience: AUDIENCE, variables });
    for (const problem of expanded.problems) {
      notes.push({ code: "TEMPLATE_UNRESOLVED", message: `${path}: ${problem}` });
    }
    return expanded.text;
  };

  const want = (
    path: string,
    text: string,
    variables: Readonly<Partial<Record<TemplateVariable, string>>>,
  ): void => {
    files.push({ path, contents: expand(path, text, variables) });
  };

  files.push({
    path: MANIFEST_PATH,
    contents: `${JSON.stringify(pluginManifest(skillset.name, skillset.manifest), null, 2)}\n`,
  });

  const authored = (unit: SkillsetUnit): void => {
    for (const file of unit.files) {
      want(posix(SKILLS_DIR, unit.name, file.relative), file.contents, PLUGIN_VARIABLES);
    }
  };
  for (const unit of skillset.skills) {
    authored(unit);
  }

  // Only the entry file: what a subagent ships is a property of the unit, and no reader opens a
  // directory of subagent files. Anything beside it is dropped and named, the same as the project
  // compile does — a drop the user cannot see is the silent loss Principle 6 forbids.
  for (const unit of skillset.subagents) {
    const entry = unit.files.find((file) => file.relative === SUBAGENT_ENTRY) as SkillsetFile;
    want(posix(AGENTS_DIR, `${unit.name}.md`), entry.contents, PLUGIN_VARIABLES);
    for (const extra of unit.files) {
      if (extra.relative !== SUBAGENT_ENTRY) {
        notes.push({
          code: "SUBAGENT_FILE_DROPPED",
          message: `subagent "${unit.name}" ships ${extra.relative}, which no reader opens`,
        });
      }
    }
  }

  for (const command of skillset.commands) {
    want(posix(COMMANDS_DIR, command.relative), command.contents, COMMAND_VARIABLES);
  }

  if (skillset.instructions !== undefined) {
    const path = posix(SKILLS_DIR, INSTRUCTIONS_SKILL, "SKILL.md");
    if (skillset.skills.some((unit) => unit.name === INSTRUCTIONS_SKILL)) {
      // The same rule the cache reader applies to a unit authored twice: the authored copy is the
      // one that compiles. Reported rather than resolved silently, because the prose is lost.
      notes.push({
        code: "INSTRUCTIONS_DROPPED",
        message:
          `${skillset.name} ships a skill named "${INSTRUCTIONS_SKILL}", so its instruction ` +
          `prose has nowhere to go and was left out of ${path}`,
      });
    } else {
      const body = expand(path, skillset.instructions, PLUGIN_VARIABLES);
      files.push({
        path,
        contents: instructionsSkill(skillset.name, skillset.manifest, body),
      });
      notes.push({
        code: "INSTRUCTIONS_BECAME_SKILL",
        message:
          `${skillset.name}'s instructions became ${path}, because a plugin has nowhere to put ` +
          "an instruction file; Claude loads a skill when it judges it relevant rather than always",
      });
    }
  }

  return { files, notes };
};
