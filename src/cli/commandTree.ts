/**
 * What the CLI registers, as plain data.
 *
 * `completion` generates from this rather than from a list written beside it. v1's completion had
 * such a list in three places — the bash script, the zsh script and its own test fixture — and by
 * the end it was missing ten commands and offering four that had no branch behind them.
 *
 * The walk goes through commander's `Help` helper rather than the raw `commands`/`options` arrays,
 * which is not interchangeable: the raw arrays include commands the CLI hides and omit both `help`
 * and `-h, --help`, because commander materialises those lazily the first time help is rendered.
 */

import type { Command } from "commander";

import type { CommandNode } from "../commands/completion.js";

const HELP_WIDTH = 80;

export const describeProgram = (program: Command): CommandNode => {
  const helper = program.createHelp();
  helper.prepareContext({ error: false, helpWidth: HELP_WIDTH });

  const describe = (command: Command, path: string): CommandNode => ({
    path,
    name: command.name(),
    description: command.description(),
    args: command.registeredArguments.map((argument) => ({
      name: argument.name(),
      variadic: argument.variadic,
    })),
    options: helper.visibleOptions(command).map((option) => ({
      long: option.long ?? undefined,
      short: option.short ?? undefined,
      description: option.description,
      // `--flag <value>` and `--flag [value]` both consume the next word; a boolean flag does not,
      // and a script that gets this wrong miscounts every argument position after it.
      takesValue: option.required || option.optional,
    })),
    subcommands: helper
      .visibleCommands(command)
      .map((child) => describe(child, path === "" ? child.name() : `${path} ${child.name()}`)),
  });

  return describe(program, "");
};
