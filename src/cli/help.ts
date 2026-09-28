import type { Command } from "commander";

import { installRoot, packageRoot } from "../core/pkg.js";

export const LEARN_MORE = `To learn more, run \`nori-skillsets --help\`, or read the source at ${installRoot}`;

const pad = (text: string, width: number): string => text.padEnd(width, " ");

/** How a command is invoked, spelled out from what it registered rather than hardcoded. */
const usageOf = (command: Command): string =>
  [
    command.name(),
    ...command.registeredArguments.map((argument) =>
      argument.required ? `<${argument.name()}>` : `[${argument.name()}]`,
    ),
    ...(command.commands.length > 0 ? ["<subcommand>"] : []),
  ].join(" ");

/**
 * The root help, with the command list derived from the registered commands so it cannot drift
 * away from what the CLI actually accepts.
 */
export const rootHelp = (program: Command): string => {
  const commands = program.commands.map((command) => ({
    usage: usageOf(command),
    description: command.description(),
  }));
  const width = Math.max(...commands.map((command) => command.usage.length), 13) + 2;

  return [
    "Use this CLI tool to compile published skillsets from a backing Git repository into agent",
    "configuration a project actually reads.",
    "",
    "Usage: nori-skillsets <command> [options]",
    "",
    "Commands:",
    ...commands.map((command) => `  ${pad(command.usage, width)}${command.description}`),
    "",
    "Options:",
    `  ${pad("--json", width)}emit machine-readable JSON on stdout`,
    `  ${pad("-h, --help", width)}show this help`,
    `  ${pad("-V, --version", width)}show the version`,
    "",
    "Run `nori-skillsets <command> --help` for the options of a single command.",
    "",
    "Choose a repository: config set repository --value <git-url-or-checkout>.",
    "Edit a checkout with an editor and Git. Preview with layer --local.",
    "Release with the registrar, or run release <unit> (it builds in the repository checkout) and push the tag with Git.",
    "Run layer to fetch and apply published releases; unlayer removes from saved snapshots.",
    `Editing and release instructions: ${packageRoot}/assets/meta-skill/SKILL.md`,
    "Exit codes: 0 success, 1 command failed, 2 bad usage.",
    "",
    `Installed at: ${installRoot}`,
    "",
  ].join("\n");
};
