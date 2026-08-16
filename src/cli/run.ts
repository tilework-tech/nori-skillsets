import { Command, CommanderError, Help } from "commander";

import { LEARN_MORE, rootHelp } from "./help.js";
import { packageVersion, sourceFile } from "./sourceLocation.js";
import { cacheDir } from "../commands/dir.js";
import { listUnits } from "../commands/list.js";
import { newSkillset } from "../commands/new.js";

export type Io = {
  out: (text: string) => void;
  err: (text: string) => void;
  env: NodeJS.ProcessEnv;
};

const EXIT_OK = 0;
const EXIT_FAILED = 1;
const EXIT_USAGE = 2;

const USAGE_ERROR_CODES = new Set([
  "commander.unknownCommand",
  "commander.unknownOption",
  "commander.missingArgument",
  "commander.missingMandatoryOptionValue",
  "commander.excessArguments",
  "commander.invalidArgument",
  "commander.optionMissingArgument",
]);

/** Codes for which commander has already written the output the user asked for. */
const OUTPUT_ALREADY_WRITTEN_CODES = new Set([
  "commander.helpDisplayed",
  "commander.help",
  "commander.version",
]);

/** What a command hands back to the reporting layer, so text and JSON stay in step. */
type Outcome =
  | { ok: true; lines: Array<string>; data: Record<string, unknown>; notes?: Array<string> }
  | { ok: false; code: string; message: string };

const suggestionsFor = (message: string): Array<string> => {
  const listed = /\(Did you mean (?:one of )?(.+?)\?\)/s.exec(message)?.[1];
  return listed === undefined ? [] : listed.split(",").map((candidate) => candidate.trim());
};

const buildProgram = (io: Io, collect: (outcome: Outcome) => void): Command => {
  const program = new Command();

  program
    .name("nori-skillsets")
    .description("Manage skillsets on this machine")
    .version(packageVersion(), "-V, --version")
    .option("--json", "emit machine-readable JSON on stdout")
    // Scopes options after a subcommand name to that subcommand, so `new --version 1.2.0` sets a
    // manifest version instead of printing the CLI's own version. Every subcommand therefore
    // declares `--json` itself, and `resolveWantsJson` reads whichever one carried it.
    .enablePositionalOptions()
    .showSuggestionAfterError(true)
    .showHelpAfterError(true)
    .exitOverride()
    .configureOutput({
      writeOut: io.out,
      writeErr: io.err,
      outputError: (str, write) => write(str),
      getOutHelpWidth: () => 80,
      getErrHelpWidth: () => 80,
      getOutHasColors: () => false,
      getErrHasColors: () => false,
    })
    .configureHelp({
      // `copyInheritedSettings` hands this configuration to every subcommand, so without the
      // parent check `list --help` would print the root help instead of its own.
      formatHelp: (cmd, helper) =>
        cmd.parent === null ? rootHelp(cmd) : Help.prototype.formatHelp.call(helper, cmd, helper),
    });

  program
    .command("new")
    .description("Create a new skillset in the local cache")
    .argument("<name>", "name of the skillset, used as its directory name")
    .option("--version <version>", "exact starting version, e.g. 1.0.0")
    .option("--description <text>", "one-line description")
    .option("--owner <email>", "owner, recorded once at creation")
    .option("--license <spdx>", "SPDX license identifier")
    .option("--keywords <list>", "comma-separated keywords")
    .option("--json", "emit machine-readable JSON on stdout")
    .addHelpText("after", `\nSource: ${sourceFile("commands/new")}`)
    .action(async (name: string, options: Record<string, string | undefined>) => {
      const keywords = options.keywords?.split(",").map((keyword) => keyword.trim());
      const result = await newSkillset(
        {
          name,
          version: options.version,
          description: options.description,
          owner: options.owner,
          license: options.license,
          keywords,
        },
        io.env,
      );
      collect(
        result.ok
          ? { ok: true, lines: [result.dir], data: { name: result.name, dir: result.dir } }
          : { ok: false, code: result.code, message: result.message },
      );
    });

  program
    .command("list")
    .description("List the skillsets in the local cache")
    .option("--json", "emit machine-readable JSON on stdout")
    .addHelpText("after", `\nSource: ${sourceFile("commands/list")}`)
    .action(async () => {
      const result = await listUnits(io.env);
      collect({
        ok: true,
        lines: result.units.map((unit) => unit.name),
        data: { units: result.units, problems: result.problems },
        notes: result.problems.map((problem) => `skipped ${problem.name}: ${problem.message}`),
      });
    });

  program
    .command("dir")
    .description("Print the local cache directory")
    .option("--json", "emit machine-readable JSON on stdout")
    .addHelpText("after", `\nSource: ${sourceFile("commands/dir")}`)
    .action(() => {
      const dir = cacheDir(io.env);
      collect({ ok: true, lines: [dir], data: { dir } });
    });

  return program;
};

const reportOutcome = (outcome: Outcome, io: Io, wantsJson: boolean): number => {
  if (wantsJson) {
    io.out(
      `${JSON.stringify(
        outcome.ok
          ? { ok: true, data: outcome.data }
          : { ok: false, error: { code: outcome.code, message: outcome.message } },
      )}\n`,
    );
    return outcome.ok ? EXIT_OK : EXIT_FAILED;
  }

  if (!outcome.ok) {
    io.err(`${outcome.message}\n`);
    return EXIT_FAILED;
  }
  for (const note of outcome.notes ?? []) {
    io.err(`${note}\n`);
  }
  for (const line of outcome.lines) {
    io.out(`${line}\n`);
  }
  return EXIT_OK;
};

const reportUsageError = (
  err: CommanderError,
  io: Io,
  wantsJson: boolean,
  buffered: string,
  commandNames: Array<string>,
): number => {
  const message = err.message.replace(/^error: /, "");
  if (wantsJson) {
    io.out(
      `${JSON.stringify({
        ok: false,
        error: {
          code: err.code === "commander.unknownCommand" ? "UNKNOWN_COMMAND" : "USAGE_ERROR",
          message,
          suggestions: suggestionsFor(buffered),
        },
      })}\n`,
    );
    return EXIT_USAGE;
  }

  io.err(buffered);
  io.err(`Available commands: ${commandNames.join(", ")}\n`);
  io.err("Run `nori-skillsets --help` for usage.\n");
  io.err(`Source: ${sourceFile("cli/run")}\n`);
  return EXIT_USAGE;
};

/**
 * Whether JSON was actually requested, according to the options commander resolved.
 *
 * `--json` is declared on the root and on every subcommand, so either may carry it depending on
 * where the user put it. Anything commander consumed as some other flag's value is absent here.
 */
const resolveWantsJson = (program: Command): boolean =>
  program.opts().json === true || program.commands.some((command) => command.opts().json === true);

const reportMissingCommand = (
  io: Io,
  wantsJson: boolean,
  buffered: string,
  commandNames: Array<string>,
): number => {
  const message = `no command given; expected one of ${commandNames.join(", ")}`;
  if (wantsJson) {
    io.out(`${JSON.stringify({ ok: false, error: { code: "NO_COMMAND", message } })}\n`);
    return EXIT_USAGE;
  }
  io.err(buffered);
  io.err(`${message}\n`);
  io.err("Run `nori-skillsets --help` for usage.\n");
  return EXIT_USAGE;
};

/**
 * Last-resort boundary for errors no command anticipated, such as a cache the user cannot write.
 *
 * This is the one place a catch-all belongs: the alternative is an unhandled rejection that
 * prints a stack trace and, under `--json`, emits nothing an agent can parse.
 */
const reportUnexpectedError = (
  err: unknown,
  io: Io,
  wantsJson: boolean,
  emitPointer: () => void,
): number => {
  const message = err instanceof Error ? err.message : String(err);
  if (wantsJson) {
    io.out(`${JSON.stringify({ ok: false, error: { code: "UNEXPECTED", message } })}\n`);
  } else {
    io.err(`${message}\n`);
    emitPointer();
  }
  return EXIT_FAILED;
};

/**
 * Runs one CLI invocation and returns its exit code.
 *
 * Nothing here touches `process`: streams and environment both arrive through `io`, which is what
 * lets the tests drive the real CLI in-process.
 */
export const run = async (argv: Array<string>, io: Io): Promise<number> => {
  // Pre-parse scan: the JSON decision has to exist before commander can report a usage error. On
  // the success path the resolved option supersedes it, so a `--json` consumed as another flag's
  // value does not silently switch the output format.
  let wantsJson = argv.includes("--json");
  const asksForHelp = argv.includes("--help") || argv.includes("-h");

  // Commander writes usage errors out as it throws, so they are buffered and replayed only once
  // the JSON-versus-prose decision has been made.
  let buffered = "";
  const bufferedIo: Io = { ...io, err: (text) => (buffered += text) };

  let outcome: Outcome | undefined;
  const program = buildProgram(bufferedIo, (result) => {
    outcome = result;
  });
  const commandNames = program.commands.map((command) => command.name());

  const emitPointer = (): void => {
    if (!wantsJson && !asksForHelp) {
      io.err(`${LEARN_MORE}\n`);
    }
  };

  if (argv.length === 0) {
    // Commander's default for a command with subcommands is help on stderr with exit 1, which an
    // agent reads as a failure.
    program.outputHelp();
    return EXIT_OK;
  }

  let exitCode: number;
  try {
    await program.parseAsync(argv, { from: "user" });
    wantsJson = resolveWantsJson(program);
    exitCode = outcome === undefined ? EXIT_OK : reportOutcome(outcome, io, wantsJson);
  } catch (err) {
    if (!(err instanceof CommanderError)) {
      return reportUnexpectedError(err, io, wantsJson, emitPointer);
    }
    // Commander raises a help code both when help was asked for and when it fell back to help
    // because no command was named. Only the former is a success.
    if (
      OUTPUT_ALREADY_WRITTEN_CODES.has(err.code) &&
      (asksForHelp || argv[0] === "-V" || argv[0] === "--version")
    ) {
      io.err(buffered);
      return EXIT_OK;
    }
    if (USAGE_ERROR_CODES.has(err.code)) {
      exitCode = reportUsageError(err, io, wantsJson, buffered, commandNames);
    } else {
      exitCode = reportMissingCommand(io, wantsJson, buffered, commandNames);
    }
  }

  emitPointer();
  return exitCode;
};
