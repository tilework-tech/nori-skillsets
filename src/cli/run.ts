import path from "node:path";

import { Command, CommanderError, Help, Option } from "commander";

import { describeProgram } from "./commandTree.js";
import { LEARN_MORE, rootHelp } from "./help.js";
import { sourceFile } from "./sourceLocation.js";
import { packageBinNames, packageVersion } from "../core/pkg.js";
import { SHELLS, completionScript } from "../commands/completion.js";
import {
  configAdd,
  configGet,
  configInteractive,
  configList,
  configRemove,
  configSet,
  configUnset,
  type ConfigInteractiveResult,
  type ConfigWriteResult,
  type ConfigFailure,
} from "../commands/config.js";
import { cacheDir } from "../commands/dir.js";
import { cloneUnit, type CloneResult } from "../commands/clone.js";
import { promoteUnit, type PromoteResult } from "../commands/promote.js";
import { publishUnit, type PublishResult } from "../commands/publish.js";
import { submitUnit, type SubmitResult } from "../commands/submit.js";
import { downloadUnit, type DownloadResult } from "../commands/download.js";
import { searchRegistrar, type SearchCommandResult } from "../commands/search.js";
import { syncCache, type SyncResult } from "../commands/sync.js";
import { editSkillset } from "../commands/edit.js";
import { exportSkillset, type ExportResult } from "../commands/export.js";
import { forkSkillset, type ForkResult } from "../commands/fork.js";
import {
  explainPath,
  statusOf,
  type ExplainResult,
  type InspectFailure,
  type StatusResult,
} from "../commands/inspect.js";
import { initProject, type InitResult } from "../commands/init.js";
import { login, type LoginResult } from "../commands/login.js";
import { logout } from "../commands/logout.js";
import { isInteractive } from "../core/interactivity.js";
import { ASSIST_ENGINES, type AssistEngine } from "../core/assist.js";
import { listUnits } from "../commands/list.js";
import { newSkillset } from "../commands/new.js";
import {
  addLayer,
  clearStack,
  removeLayer,
  switchStack,
  type StackResult,
} from "../commands/stack.js";
import { AGENT_NAMES, type AgentName } from "../core/agents.js";
import { CONFIG_KEYS } from "../core/config.js";
import { nearestMatches } from "../core/suggest.js";

export type Io = {
  out: (text: string) => void;
  err: (text: string) => void;
  env: NodeJS.ProcessEnv;
  /** Where a compile lands when `--project` is not given. */
  cwd: string;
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
  | {
      ok: false;
      code: string;
      message: string;
      suggestions?: Array<string>;
      /** Overrides the default failure code, for input the CLI could have enumerated up front. */
      exit?: number;
      source?: string;
    };

const suggestionsFor = (message: string): Array<string> => {
  const listed = /\(Did you mean (?:one of )?(.+?)\?\)/s.exec(message)?.[1];
  return listed === undefined ? [] : listed.split(",").map((candidate) => candidate.trim());
};

/**
 * The whole command tree, freshly built.
 *
 * Exported because `completion` generates from what is registered here rather than from a list
 * typed out beside it — v1's completion had such a list and it had drifted by ten commands. A fresh
 * `Command` per call is required either way: commander's state is mutable and leaks between parses.
 */
export const buildProgram = (io: Io, collect: (outcome: Outcome) => void): Command => {
  const program = new Command();

  program
    .name("nori-skillsets")
    .description("Manage skillsets on this machine")
    .version(packageVersion(), "-V, --version")
    .option("--json", "emit machine-readable JSON on stdout")
    .option("-n, --non-interactive", "disable interactive prompts; require all values via flags")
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
          : {
              ok: false,
              code: result.code,
              message: result.message,
              exit: result.code === "INVALID_NAME" ? EXIT_USAGE : EXIT_FAILED,
            },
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

  program
    .command("fork")
    .description("Copy a skillset in the local cache under a new name")
    .argument("<source>", "skillset to copy; it is left untouched")
    .argument("<name>", "name for the copy, used as its directory name")
    .option("--version <version>", "exact version for the copy; defaults to a fresh 1.0.0")
    .option("--json", "emit machine-readable JSON on stdout")
    .addHelpText("after", `\nSource: ${sourceFile("commands/fork")}`)
    .action(async (source: string, name: string, options: { version?: string }) => {
      collect(forkOutcome(await forkSkillset({ source, name, version: options.version }, io.env)));
    });

  program
    .command("edit")
    .description("Print the directory holding a skillset's source, so a change can be made there")
    .argument("[name]", "skillset to locate; omit for the last layer compiled into this folder")
    .option("--project <dir>", "project whose stack to read; defaults to the working directory")
    .option("--json", "emit machine-readable JSON on stdout")
    .addHelpText("after", `\nSource: ${sourceFile("commands/edit")}`)
    .action(async (name: string | undefined, options: { project?: string }) => {
      collect(await editOutcome(name, options.project ?? io.cwd, io.env));
    });

  program
    .command("export")
    .description("Write a skillset out as a Claude Code plugin directory")
    .argument("<name>", "skillset to write out; it is left untouched")
    .argument("<dir>", "directory to create and write the plugin into; it must not exist yet")
    .option("--json", "emit machine-readable JSON on stdout")
    .addHelpText("after", `\nSource: ${sourceFile("commands/export")}`)
    .action(async (name: string, dir: string) => {
      collect(
        exportOutcome(await exportSkillset({ name, dir: path.resolve(io.cwd, dir) }, io.env)),
      );
    });

  program
    .command("login")
    .description("Authenticate with a registrar")
    .option("--registrar <url>", "registrar URL to authenticate against")
    .option("--token <token>", "API token for direct authentication")
    .option("--email <email>", "email for Firebase email/password authentication")
    .option("--password <password>", "password for Firebase email/password authentication")
    .option("--google", "use Google SSO authentication")
    .option("--no-localhost", "use headless Google SSO flow (no local HTTP server)")
    .option("--json", "emit machine-readable JSON on stdout")
    .addHelpText("after", `\nSource: ${sourceFile("commands/login")}`)
    .action(
      async (options: {
        registrar?: string;
        token?: string;
        email?: string;
        password?: string;
        google?: boolean;
        localhost?: boolean;
        json?: boolean;
      }) => {
        const interactive = isInteractive({
          nonInteractiveFlag: program.opts().nonInteractive === true,
          env: io.env,
        });
        const result = await login(
          {
            registrar: options.registrar,
            token: options.token,
            email: options.email,
            password: options.password,
            google: options.google,
            noLocalhost: options.localhost === false,
            interactive,
          },
          io.env,
        );
        collect(loginOutcome(result));
      },
    );

  program
    .command("logout")
    .description("Clear stored registrar credentials")
    .option("--json", "emit machine-readable JSON on stdout")
    .addHelpText("after", `\nSource: ${sourceFile("commands/logout")}`)
    .action(async () => {
      const result = await logout(io.env);
      collect({
        ok: true,
        lines: [result.path],
        data: { path: result.path },
      });
    });

  program
    .command("download")
    .description("Download a unit from the registrar into the local cache")
    .argument("<unit>", "unit to download, optionally with @version")
    .option("--json", "emit machine-readable JSON on stdout")
    .addHelpText("after", `\nSource: ${sourceFile("commands/download")}`)
    .action(async (unit: string) => {
      collect(downloadOutcome(await downloadUnit({ spec: unit }, io.env)));
    });

  program
    .command("clone")
    .description("Clone a unit from the org repo via dep-aware sparse checkout")
    .argument("<name>", "unit to clone")
    .option("--json", "emit machine-readable JSON on stdout")
    .addHelpText("after", `\nSource: ${sourceFile("commands/clone")}`)
    .action(async (name: string) => {
      collect(cloneOutcome(await cloneUnit({ name }, io.env)));
    });

  program
    .command("submit")
    .description("Submit a skillset from the local cache to the org repo for review")
    .argument("<name>", "skillset to submit")
    .option("--json", "emit machine-readable JSON on stdout")
    .addHelpText("after", `\nSource: ${sourceFile("commands/submit")}`)
    .action(async (name: string) => {
      collect(submitOutcome(await submitUnit({ name }, io.env)));
    });

  program
    .command("publish")
    .description("Resolve dependencies, lock, and tag a unit on main")
    .argument("<name>", "unit to publish")
    .option("--json", "emit machine-readable JSON on stdout")
    .addHelpText("after", `\nSource: ${sourceFile("commands/publish")}`)
    .action(async (name: string) => {
      collect(publishOutcome(await publishUnit({ name }, io.env)));
    });

  program
    .command("promote")
    .description("Promote an inlined skill or subagent to a top-level unit in the org repo")
    .argument("<skillset>", "skillset containing the inlined unit")
    .argument("<unit>", "inlined skill or subagent to promote")
    .option("--json", "emit machine-readable JSON on stdout")
    .addHelpText("after", `\nSource: ${sourceFile("commands/promote")}`)
    .action(async (skillset: string, unit: string) => {
      collect(promoteOutcome(await promoteUnit({ skillset, unit }, io.env)));
    });

  program
    .command("search")
    .description("Search the registrar for units matching a query")
    .argument("<query>", "text to search for")
    .option("--type <type>", "restrict to one unit type: skillset, skill or subagent")
    .option("--limit <n>", "maximum number of results per type", parseInt)
    .option("--json", "emit machine-readable JSON on stdout")
    .addHelpText("after", `\nSource: ${sourceFile("commands/search")}`)
    .action(async (query: string, options: { type?: string; limit?: number }) => {
      collect(
        searchOutcome(
          await searchRegistrar({ query, type: options.type, limit: options.limit }, io.env),
        ),
      );
    });

  program
    .command("sync")
    .description("Refresh all cached units from the registrar")
    .option("--json", "emit machine-readable JSON on stdout")
    .addHelpText("after", `\nSource: ${sourceFile("commands/sync")}`)
    .action(async () => {
      collect(syncOutcome(await syncCache(io.env)));
    });

  program
    .command("completion")
    .description("Print a shell completion script for this CLI")
    .argument("<shell>", `shell to generate for; one of ${SHELLS.join(", ")}`)
    .option("--json", "emit machine-readable JSON on stdout")
    .addHelpText("after", `\nSource: ${sourceFile("commands/completion")}`)
    .action((shell: string) => {
      collect(completionOutcome(shell, program));
    });

  addConfigCommand(program, io, collect);
  addStackCommands(program, io, collect);
  addInspectCommands(program, io, collect);

  return program;
};

const cloneOutcome = (result: CloneResult): Outcome => {
  if (!result.ok) {
    return {
      ok: false,
      code: result.code,
      message: result.message,
      suggestions: result.suggestions,
      exit: result.usage ? EXIT_USAGE : EXIT_FAILED,
      source: sourceFile("commands/clone"),
    };
  }
  return {
    ok: true,
    lines: [result.dest],
    data: {
      name: result.name,
      type: result.type,
      dest: result.dest,
      deps: result.deps,
    },
    notes:
      result.deps.length > 0
        ? [`cloned ${result.name} with ${result.deps.length} dep(s): ${result.deps.join(", ")}`]
        : [`cloned ${result.name}`],
  };
};

const submitOutcome = (result: SubmitResult): Outcome => {
  if (!result.ok) {
    return {
      ok: false,
      code: result.code,
      message: result.message,
      suggestions: result.suggestions,
      exit: result.usage ? EXIT_USAGE : EXIT_FAILED,
      source: sourceFile("commands/submit"),
    };
  }
  return {
    ok: true,
    lines: [result.pullRequest.url],
    data: {
      name: result.name,
      branch: result.branch,
      pullRequest: result.pullRequest,
    },
    notes: [
      `submitted ${result.name} on branch ${result.branch} — PR #${result.pullRequest.number}`,
    ],
  };
};

const publishOutcome = (result: PublishResult): Outcome => {
  if (!result.ok) {
    return {
      ok: false,
      code: result.code,
      message: result.message,
      suggestions: result.suggestions,
      exit: result.usage ? EXIT_USAGE : EXIT_FAILED,
      source: sourceFile("commands/publish"),
    };
  }
  return {
    ok: true,
    lines: [result.tag],
    data: {
      name: result.name,
      version: result.version,
      tag: result.tag,
    },
    notes: [`published ${result.name}@${result.version} as ${result.tag}`],
  };
};

const promoteOutcome = (result: PromoteResult): Outcome => {
  if (!result.ok) {
    return {
      ok: false,
      code: result.code,
      message: result.message,
      suggestions: result.suggestions,
      exit: result.usage ? EXIT_USAGE : EXIT_FAILED,
      source: sourceFile("commands/promote"),
    };
  }
  return {
    ok: true,
    lines: [result.branch],
    data: {
      name: result.name,
      skillset: result.skillset,
      type: result.type,
      branch: result.branch,
    },
    notes: [
      `promoted ${result.name} (${result.type}) from ${result.skillset} on branch ${result.branch}`,
    ],
  };
};

const downloadOutcome = (result: DownloadResult): Outcome => {
  if (!result.ok) {
    return {
      ok: false,
      code: result.code,
      message: result.message,
      suggestions: result.suggestions,
      exit: result.usage ? EXIT_USAGE : EXIT_FAILED,
      source: sourceFile("commands/download"),
    };
  }
  const notes: string[] = [];
  if (result.skipped) {
    notes.push(`${result.name}@${result.version} is already in the cache`);
  } else {
    notes.push(`downloaded ${result.name}@${result.version}`);
  }
  if (result.deps && result.deps.length > 0) {
    notes.push(
      `materialized ${result.deps.length} dep(s): ${result.deps.map((d) => d.name).join(", ")}`,
    );
  }
  if (result.depProblems && result.depProblems.length > 0) {
    for (const p of result.depProblems) {
      notes.push(`warning: dependency ${p.name} failed: ${p.message}`);
    }
  }
  return {
    ok: true,
    lines: [result.dir],
    data: {
      name: result.name,
      dir: result.dir,
      version: result.version,
      type: result.type,
      skipped: result.skipped,
      deps: result.deps,
      depProblems: result.depProblems,
    },
    notes,
  };
};

const searchOutcome = (result: SearchCommandResult): Outcome => {
  if (!result.ok) {
    return {
      ok: false,
      code: result.code,
      message: result.message,
      suggestions: result.suggestions,
      exit: result.usage ? EXIT_USAGE : EXIT_FAILED,
      source: sourceFile("commands/search"),
    };
  }
  return {
    ok: true,
    lines: result.hits.map((hit) =>
      hit.description ? `${hit.name}\t${hit.description}` : hit.name,
    ),
    data: { query: result.query, hits: result.hits },
    notes:
      result.hits.length === 0
        ? [`no results for ${JSON.stringify(result.query)}`]
        : [`${result.hits.length} result(s)`],
  };
};

const syncOutcome = (result: SyncResult): Outcome => {
  if (!result.ok) {
    return {
      ok: false,
      code: result.code,
      message: result.message,
      exit: EXIT_FAILED,
      source: sourceFile("commands/sync"),
    };
  }
  const lines: Array<string> = [];
  for (const item of result.updated) {
    lines.push(`${item.name}\t${item.from} -> ${item.to}`);
  }
  for (const item of result.current) {
    lines.push(`${item.name}\t${item.version} (current)`);
  }
  for (const item of result.failed) {
    lines.push(`${item.name}\t${item.code}`);
  }
  const notes: Array<string> = [];
  const parts: Array<string> = [];
  if (result.updated.length > 0) parts.push(`${result.updated.length} updated`);
  if (result.current.length > 0) parts.push(`${result.current.length} already current`);
  if (result.failed.length > 0) parts.push(`${result.failed.length} failed`);
  notes.push(parts.length > 0 ? parts.join(", ") : "nothing to sync");
  for (const problem of result.problems) {
    notes.push(`skipped ${problem.name}: ${problem.message}`);
  }
  return {
    ok: true,
    lines,
    data: {
      updated: result.updated,
      current: result.current,
      failed: result.failed,
      problems: result.problems,
    },
    notes,
  };
};

const loginOutcome = (result: LoginResult): Outcome => {
  if (!result.ok) {
    return {
      ok: false,
      code: result.code,
      message: result.message,
      exit:
        result.code === "INVALID_FLAGS" || result.code === "MISSING_REGISTRAR"
          ? EXIT_USAGE
          : EXIT_FAILED,
      source: sourceFile("commands/login"),
    };
  }
  return {
    ok: true,
    lines: [result.registrar],
    data: { registrar: result.registrar, method: result.method, path: result.path },
  };
};

/**
 * A fork's outcome, as both prose and JSON.
 *
 * stdout is the one directory the caller now wants to be in, so `cd "$(… fork a b)"` works; what the
 * fork did not inherit goes to stderr, because a dropped field the user cannot see is the silent
 * loss this verb exists to avoid.
 */
const forkOutcome = (result: ForkResult): Outcome => {
  if (!result.ok) {
    return {
      ok: false,
      code: result.code,
      message: result.message,
      suggestions: result.suggestions,
      exit: result.usage ? EXIT_USAGE : EXIT_FAILED,
      source: sourceFile("commands/fork"),
    };
  }
  return {
    ok: true,
    lines: [result.dir],
    data: {
      name: result.name,
      dir: result.dir,
      version: result.version,
      source: result.source,
      sourceVersion: result.sourceVersion,
      dropped: result.dropped,
    },
    notes: [
      `forked ${result.source}@${result.sourceVersion} as ${result.name}@${result.version}`,
      ...result.dropped.map(
        (field) => `dropped ${field}, which names the source rather than its content`,
      ),
    ],
  };
};

/**
 * A skillset written out as a Claude plugin, as both prose and JSON.
 *
 * stdout is the directory and nothing else, so it can be substituted straight into the install
 * command. What the conversion changed is in the JSON document as well as on stderr: under `--json`
 * stdout is the whole answer, and the instruction prose becoming an on-demand skill is exactly the
 * degradation a caller parsing that answer needs to see. It is `conversion` rather than `notes`
 * because every other verb's `data.notes` is an array of strings, and one key name with two shapes
 * is a trap in the one output an agent parses.
 */
const exportOutcome = (result: ExportResult): Outcome => {
  if (!result.ok) {
    return {
      ok: false,
      code: result.code,
      message: result.message,
      suggestions: result.suggestions,
      exit: result.usage ? EXIT_USAGE : EXIT_FAILED,
      source: sourceFile("commands/export"),
    };
  }
  return {
    ok: true,
    lines: [result.dir],
    data: { name: result.name, dir: result.dir, conversion: result.notes },
    notes: result.notes.map((note) => note.message),
  };
};

/** Where a skillset's source lives, as both prose and JSON. */
const editOutcome = async (
  name: string | undefined,
  root: string,
  env: NodeJS.ProcessEnv,
): Promise<Outcome> => {
  const result = await editSkillset({ name, root }, env);
  if (!result.ok) {
    return {
      ok: false,
      code: result.code,
      message: result.message,
      suggestions: result.suggestions,
      exit: result.usage ? EXIT_USAGE : EXIT_FAILED,
      source: sourceFile("commands/edit"),
    };
  }
  return {
    ok: true,
    lines: [result.dir],
    data: { name: result.name, dir: result.dir, fromStack: result.fromStack },
    notes: result.fromStack
      ? [`${result.name} is the last layer compiled into ${root}, so its content wins`]
      : [],
  };
};

/**
 * A completion script, as both prose and JSON.
 *
 * stdout is the script and nothing else, so `eval "$(… completion bash)"` evaluates only what was
 * generated; the install instruction joins the learn-more pointer on stderr, where a command
 * substitution does not see it.
 */
const completionOutcome = (shell: string, program: Command): Outcome => {
  const result = completionScript({
    shell,
    tree: describeProgram(program),
    binNames: packageBinNames(),
    version: packageVersion(),
  });
  if (!result.ok) {
    return {
      ok: false,
      code: result.code,
      message: result.message,
      suggestions: result.suggestions,
      exit: result.usage ? EXIT_USAGE : EXIT_FAILED,
      source: sourceFile("commands/completion"),
    };
  }
  return {
    ok: true,
    lines: result.script.split("\n"),
    data: { shell: result.shell, shells: [...SHELLS], script: result.script },
    notes: [result.install],
  };
};

const CONFIG_SOURCE = `\nSource: ${sourceFile("commands/config")}`;

const configFailure = (failure: ConfigFailure): Outcome => ({
  ok: false,
  code: failure.code,
  message: failure.message,
  suggestions: failure.suggestions,
  exit: failure.usage ? EXIT_USAGE : EXIT_FAILED,
  source: sourceFile("commands/config"),
});

/** A written key reports the value it now holds, so a caller never has to read back to confirm. */
const configWrite = (result: ConfigWriteResult): Outcome =>
  result.ok
    ? {
        ok: true,
        lines: result.entry.value,
        data: {
          key: result.entry.key,
          value: result.entry.value,
          isSet: result.entry.isSet,
          changed: result.changed,
          path: result.path,
        },
      }
    : configFailure(result);

const configInteractiveOutcome = (result: ConfigInteractiveResult): Outcome => {
  if (!result.ok) {
    return {
      ok: false,
      code: result.code,
      message: result.message,
      exit: result.code === "CANCELLED" ? EXIT_OK : EXIT_FAILED,
    };
  }
  return {
    ok: true,
    lines: result.entries.map((entry) => `${entry.key}=${entry.value.join(",")}`),
    data: {
      entries: Object.fromEntries(
        result.entries.map((entry) => [entry.key, { value: entry.value, isSet: entry.isSet }]),
      ),
      changed: result.changed,
      path: result.path,
    },
  };
};

const addConfigCommand = (program: Command, io: Io, collect: (outcome: Outcome) => void): void => {
  const keys = CONFIG_KEYS.join(", ");
  const config = program
    .command("config")
    .description("Read and change the settings that apply to every project")
    .option("--json", "emit machine-readable JSON on stdout")
    .addHelpText("after", CONFIG_SOURCE);

  /** Every subcommand takes `--json` and points at its own source, per the CLI's own contract. */
  const subcommand = (name: string, description: string): Command =>
    config
      .command(name)
      .description(description)
      .option("--json", "emit machine-readable JSON on stdout")
      .addHelpText("after", CONFIG_SOURCE);

  subcommand("get", "Print the value of one setting, or its default if it is unset")
    .argument("<key>", `setting to read; one of ${keys}`)
    .action(async (key: string) => {
      const result = await configGet(key, io.env);
      collect(
        result.ok
          ? {
              ok: true,
              lines: result.entry.value,
              data: { key: result.entry.key, value: result.entry.value, isSet: result.entry.isSet },
              notes: result.problems,
            }
          : configFailure(result),
      );
    });

  subcommand("list", "Print every setting, including the ones left at their default").action(
    async () => {
      const result = await configList(io.env);
      if (!result.ok) {
        collect(configFailure(result));
        return;
      }
      collect({
        ok: true,
        lines: result.entries.map((entry) => `${entry.key}=${entry.value.join(",")}`),
        // Keyed by name rather than a list, so a reader can index straight into the answer.
        data: Object.fromEntries(
          result.entries.map((entry) => [entry.key, { value: entry.value, isSet: entry.isSet }]),
        ),
        notes: result.problems,
      });
    },
  );

  subcommand("set", "Replace a setting's whole value")
    .argument("<key>", `setting to write; one of ${keys}`)
    .option(
      "--value <value>",
      "one value; repeat the flag for a setting that holds several",
      (value: string, seen: Array<string>) => [...seen, value],
      [] as Array<string>,
    )
    .action(async (key: string, options: { value: Array<string> }) => {
      collect(configWrite(await configSet({ key, values: options.value }, io.env)));
    });

  subcommand("add", "Add one value to a setting, leaving the rest in place")
    .argument("<key>", `setting to extend; one of ${keys}`)
    .requiredOption(
      "--value <value>",
      "the value to add; adding one already present changes nothing",
    )
    .action(async (key: string, options: { value: string }) => {
      collect(configWrite(await configAdd({ key, value: options.value }, io.env)));
    });

  subcommand("remove", "Remove one value from a setting, leaving the rest in place")
    .argument("<key>", `setting to shorten; one of ${keys}`)
    .requiredOption(
      "--value <value>",
      "the value to remove; removing an absent one changes nothing",
    )
    .action(async (key: string, options: { value: string }) => {
      collect(configWrite(await configRemove({ key, value: options.value }, io.env)));
    });

  subcommand("unset", "Clear a setting, returning it to its default")
    .argument("<key>", `setting to clear; one of ${keys}`)
    .action(async (key: string) => {
      collect(configWrite(await configUnset(key, io.env)));
    });
};

const STACK_SOURCE = `\nSource: ${sourceFile("commands/stack")}`;

/**
 * A compile's outcome, as both prose and JSON.
 *
 * stdout is the list of paths written, so it stays pipeable; everything the compile had to say —
 * collisions, capability gaps, refusals — goes to stderr. A refusal does *not* fail the run: it is
 * the designed outcome of edit detection rather than an error, and exiting non-zero for an expected
 * outcome teaches a caller to write `|| true`, which then swallows the failures that matter.
 */
const stackOutcome = (result: StackResult): Outcome => {
  if (!result.ok) {
    return {
      ok: false,
      code: result.code,
      message: result.message,
      suggestions: result.suggestions,
      exit: result.usage ? EXIT_USAGE : EXIT_FAILED,
      source: sourceFile("commands/stack"),
    };
  }
  const notes = [...result.notes];
  for (const refusal of result.refusals) {
    notes.push(`refused ${refusal.path}: ${refusal.message}`);
  }
  for (const handback of result.kept) {
    notes.push(`kept ${handback.path}: ${handback.message}`);
  }
  if (result.refusals.length > 0) {
    notes.push(`${result.refusals.length} path(s) refused; nothing there was overwritten`);
  }
  return {
    ok: true,
    lines: result.written,
    data: {
      layers: result.layers,
      agents: result.agents,
      written: result.written,
      unchanged: result.unchanged,
      removed: result.removed,
      kept: result.kept,
      refusals: result.refusals,
      notes: result.notes,
    },
    notes,
  };
};

type StackFlags = { project?: string; strict?: boolean; agent?: Array<string> };

/** The targets a `--agent` flag asked for, or none to fall back to the folder and the setting. */
const requestedAgents = (options: StackFlags): Array<AgentName> | undefined =>
  options.agent === undefined || options.agent.length === 0
    ? undefined
    : (options.agent as Array<AgentName>);

const addStackCommands = (program: Command, io: Io, collect: (outcome: Outcome) => void): void => {
  /** Every compile verb takes the same three flags, so none of them needs a working directory. */
  const stackCommand = (name: string, description: string): Command =>
    program
      .command(name)
      .description(description)
      .option("--project <dir>", "project to compile into; defaults to the working directory")
      .option(
        "--agent <name>",
        `compile for this target only, repeat for several; one of ${AGENT_NAMES.join(", ")}`,
        (value: string, seen: Array<string>) => [...seen, value],
        [] as Array<string>,
      )
      .option("--strict", "fail instead of choosing when two layers want the same name")
      .option("--json", "emit machine-readable JSON on stdout")
      .addHelpText("after", STACK_SOURCE);

  stackCommand("switch", "Replace this folder's layer stack and compile it")
    .argument(
      "[names...]",
      "skillsets to compile, earliest first; omit to recompile the recorded stack",
    )
    .action(async (names: Array<string>, options: StackFlags) => {
      collect(
        stackOutcome(
          await switchStack(
            {
              root: options.project ?? io.cwd,
              names: names.length > 0 ? names : undefined,
              agents: requestedAgents(options),
              strict: options.strict,
            },
            io.env,
          ),
        ),
      );
    });

  stackCommand("layer", "Add a skillset on top of this folder's stack and recompile")
    .argument("<name>", "skillset to add; its instructions read last")
    .action(async (name: string, options: StackFlags) => {
      collect(
        stackOutcome(
          await addLayer(
            {
              root: options.project ?? io.cwd,
              name,
              agents: requestedAgents(options),
              strict: options.strict,
            },
            io.env,
          ),
        ),
      );
    });

  stackCommand("unlayer", "Remove a skillset from this folder's stack and recompile")
    .argument("<name>", "skillset to remove; removing one that is absent changes nothing")
    .action(async (name: string, options: StackFlags) => {
      collect(
        stackOutcome(
          await removeLayer(
            {
              root: options.project ?? io.cwd,
              name,
              agents: requestedAgents(options),
              strict: options.strict,
            },
            io.env,
          ),
        ),
      );
    });

  // `init` takes `--agent` because the targets decide which directories are read, but not
  // `--strict`: there is one layer to compile and nothing for it to conflict with.
  program
    .command("init")
    .description("Adopt the agent configuration this folder already has as a new skillset")
    .argument("[name]", "name for the skillset the folder's configuration becomes")
    .option("--project <dir>", "project to adopt from; defaults to the working directory")
    .option(
      "--agent <name>",
      `read and compile for this target only, repeat for several; one of ${AGENT_NAMES.join(", ")}`,
      (value: string, seen: Array<string>) => [...seen, value],
      [] as Array<string>,
    )
    .addOption(
      new Option(
        "--assist [engine]",
        "ask a coding agent for name, description, and collision choices",
      ).preset("claude"),
    )
    .option("--json", "emit machine-readable JSON on stdout")
    .addHelpText("after", `\nSource: ${sourceFile("commands/init")}`)
    .action(async (name: string | undefined, options: StackFlags & { assist?: string }) => {
      if (options.assist !== undefined) {
        const engine = options.assist;
        if (!(ASSIST_ENGINES as ReadonlyArray<string>).includes(engine)) {
          collect({
            ok: false,
            code: "INVALID_ENGINE",
            message:
              `${JSON.stringify(engine)} is not an engine this version can ask. ` +
              `Choose from ${ASSIST_ENGINES.join(", ")}`,
            suggestions: nearestMatches(engine, ASSIST_ENGINES),
            exit: EXIT_USAGE,
          });
          return;
        }
      }
      collect(
        initOutcome(
          await initProject(
            {
              root: options.project ?? io.cwd,
              name,
              agents: requestedAgents(options),
              assist: options.assist as AssistEngine | undefined,
            },
            io.env,
          ),
        ),
      );
    });

  // `clear` deliberately takes neither `--agent` nor `--strict`: it compiles nothing, so it has no
  // use for either, and passing a narrowed target list would rewrite the very record that makes a
  // later `switch` with no arguments restore what was there.
  program
    .command("clear")
    .description("Remove the compiled output, keeping the stack that produced it")
    .option("--project <dir>", "project to clear; defaults to the working directory")
    .option("--purge", "forget the stack too, so switch with no name has nothing to restore")
    .option("--json", "emit machine-readable JSON on stdout")
    .addHelpText("after", STACK_SOURCE)
    .action(async (options: { project?: string; purge?: boolean }) => {
      collect(
        stackOutcome(
          await clearStack({ root: options.project ?? io.cwd, purge: options.purge }, io.env),
        ),
      );
    });
};

/**
 * `init` reports the compile the way every other compile verb does, but its stdout is the cache
 * directory it created rather than the paths it wrote — those are almost all `unchanged`, since
 * adopting claims files where they already lie, and the one thing a caller wants next is the
 * skillset it can now layer somewhere else.
 */
const initOutcome = (result: InitResult): Outcome => {
  const compiled = stackOutcome(result as StackResult);
  if (!result.ok || !compiled.ok) {
    return compiled;
  }
  const took = [
    ...(result.adopted.instructions ? ["instructions"] : []),
    ...result.adopted.skills.map((name) => `skill ${name}`),
    ...result.adopted.subagents.map((name) => `subagent ${name}`),
    ...result.adopted.commands.map((name) => `command ${name}`),
  ];
  const data: Record<string, unknown> = {
    ...compiled.data,
    name: result.name,
    dir: result.dir,
    adopted: result.adopted,
  };
  if (result.assist !== undefined) {
    data.assist = {
      engine: result.assist.engine,
      name: result.assist.answer.name,
      description: result.assist.answer.description,
      notes: result.assist.notes,
    };
  }
  return {
    ...compiled,
    lines: [result.dir],
    data,
    notes: [`adopted into ${result.name}: ${took.join(", ")}`, ...(compiled.notes ?? [])],
  };
};

const INSPECT_SOURCE = `\nSource: ${sourceFile("commands/inspect")}`;

const inspectFailure = (failure: InspectFailure): Outcome => ({
  ok: false,
  code: failure.code,
  message: failure.message,
  exit: failure.usage ? EXIT_USAGE : EXIT_FAILED,
  source: sourceFile("commands/inspect"),
});

/** One record per line, path last, because a path may contain a space and nothing else may. */
const record = (fields: Array<string>): string => fields.join("\t");

/**
 * What a folder holds, as both prose and JSON.
 *
 * The per-path records go to stdout so they stay pipeable and the summary goes to stderr, matching
 * every other verb. Finding drift is a successful answer: it is what the verb is for.
 */
const statusOutcome = (result: StatusResult): Outcome => {
  if (!result.ok) {
    return inspectFailure(result);
  }
  if (!result.compiled) {
    return {
      ok: true,
      lines: [],
      data: { compiled: false, layers: [], agents: [], selected: {}, entries: [], counts: {} },
      notes: ["nothing has been compiled into this folder"],
    };
  }

  const notes = [
    `layers: ${result.layers.map((layer) => `${layer.name}@${layer.version}`).join(", ")}`,
    `agents: ${result.agents.join(", ")}`,
    ...Object.entries(result.counts)
      .filter(([, count]) => count > 0)
      .map(([state, count]) => `${count} ${state}`),
  ];
  return {
    ok: true,
    lines: result.entries.map((entry) => record([entry.state, entry.layer ?? "-", entry.path])),
    data: {
      compiled: true,
      layers: result.layers,
      agents: result.agents,
      selected: result.selected,
      entries: result.entries,
      counts: result.counts,
    },
    notes,
  };
};

/** Who owns one path, as one line per owner rather than one joined line for all of them. */
const explainOutcome = (result: ExplainResult): Outcome => {
  if (!result.ok) {
    return inspectFailure(result);
  }
  if (result.owners.length === 0) {
    return {
      ok: true,
      lines: [],
      data: { path: result.path, exists: result.exists, owners: [] },
      notes: [
        result.exists
          ? `${result.path} is here, but no layer compiled it; nori will not touch it`
          : `${result.path} is not here, and no layer compiled it`,
      ],
    };
  }
  return {
    ok: true,
    lines: result.owners.map((owner) =>
      record([
        owner.version === undefined ? owner.layer : `${owner.layer}@${owner.version}`,
        owner.block === undefined ? "file" : "block",
        owner.state,
        result.path,
      ]),
    ),
    data: { path: result.path, exists: result.exists, owners: result.owners },
  };
};

const addInspectCommands = (
  program: Command,
  io: Io,
  collect: (outcome: Outcome) => void,
): void => {
  program
    .command("status")
    .description("Report what is compiled into this folder, and what has changed since")
    .option("--project <dir>", "project to inspect; defaults to the working directory")
    .option("--json", "emit machine-readable JSON on stdout")
    .addHelpText("after", INSPECT_SOURCE)
    .action(async (options: { project?: string }) => {
      collect(statusOutcome(await statusOf({ root: options.project ?? io.cwd })));
    });

  program
    .command("explain")
    .description("Report which layer owns a path, or which layers hold a block in it")
    .argument("<path>", "file to account for, relative to the project or absolute")
    .option("--project <dir>", "project the path belongs to; defaults to the working directory")
    .option("--json", "emit machine-readable JSON on stdout")
    .addHelpText("after", INSPECT_SOURCE)
    .action(async (target: string, options: { project?: string }) => {
      collect(explainOutcome(await explainPath({ root: options.project ?? io.cwd, target })));
    });
};

const reportOutcome = (outcome: Outcome, io: Io, wantsJson: boolean): number => {
  if (wantsJson) {
    io.out(
      `${JSON.stringify(
        outcome.ok
          ? { ok: true, data: outcome.data }
          : {
              ok: false,
              error: {
                code: outcome.code,
                message: outcome.message,
                ...(outcome.suggestions === undefined ? {} : { suggestions: outcome.suggestions }),
              },
            },
      )}\n`,
    );
    return outcome.ok ? EXIT_OK : (outcome.exit ?? EXIT_FAILED);
  }

  if (!outcome.ok) {
    io.err(`${outcome.message}\n`);
    if (outcome.suggestions !== undefined && outcome.suggestions.length > 0) {
      io.err(`(Did you mean ${outcome.suggestions.join(", ")}?)\n`);
    }
    if (outcome.source !== undefined) {
      io.err(`Source: ${outcome.source}\n`);
    }
    return outcome.exit ?? EXIT_FAILED;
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
  helpInvocation: string,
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
  if (commandNames.length > 0) {
    io.err(`Available commands: ${commandNames.join(", ")}\n`);
  }
  io.err(`Run \`${helpInvocation}\` for usage.\n`);
  // Commander's own help already ends in a source pointer when it was printed, and two different
  // "go read this" paths in one error is worse than one.
  if (!buffered.includes("Source:")) {
    io.err(`Source: ${sourceFile("cli/run")}\n`);
  }
  return EXIT_USAGE;
};

/**
 * Whether JSON was actually requested, according to the options commander resolved.
 *
 * `--json` is declared on the root and on every subcommand at every depth, so any of them may
 * carry it depending on where the user put it. Anything commander consumed as some other flag's
 * value is absent here.
 */
const resolveWantsJson = (command: Command): boolean =>
  command.opts().json === true || command.commands.some(resolveWantsJson);

/**
 * The deepest registered command the arguments actually named.
 *
 * Without this, a mistake inside `config` would be answered with the list of *root* commands,
 * pointing the reader at the wrong interface entirely. Flags are stepped over rather than stopped
 * at, so a global option written before the command name does not hide it.
 */
const namedCommand = (program: Command, argv: Array<string>): Command => {
  let current = program;
  for (const token of argv) {
    if (token === "--") {
      break;
    }
    if (token.startsWith("-")) {
      continue;
    }
    const next = current.commands.find(
      (command) => command.name() === token || command.aliases().includes(token),
    );
    if (next === undefined) {
      break;
    }
    current = next;
  }
  return current;
};

/** How to ask for the help of whichever command the arguments reached. */
const helpFor = (command: Command): string => {
  const path = [];
  for (let at: Command | null = command; at !== null; at = at.parent) {
    path.unshift(at.name());
  }
  return `${path.join(" ")} --help`;
};

const reportMissingCommand = (
  io: Io,
  wantsJson: boolean,
  buffered: string,
  commandNames: Array<string>,
  helpInvocation: string,
): number => {
  const message = `no command given; expected one of ${commandNames.join(", ")}`;
  if (wantsJson) {
    io.out(`${JSON.stringify({ ok: false, error: { code: "NO_COMMAND", message } })}\n`);
    return EXIT_USAGE;
  }
  io.err(buffered);
  io.err(`${message}\n`);
  io.err(`Run \`${helpInvocation}\` for usage.\n`);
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
  const reached = namedCommand(program, argv);
  const commandNames = reached.commands.map((command) => command.name());
  const helpInvocation = helpFor(reached);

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
    // because no command was named. Only the former is a success — and commander itself already
    // distinguishes them by exit code, which the `help <command>` form gets right where scanning
    // argv for `--help` does not.
    if (OUTPUT_ALREADY_WRITTEN_CODES.has(err.code) && err.exitCode === 0) {
      io.err(buffered);
      return EXIT_OK;
    }
    if (USAGE_ERROR_CODES.has(err.code)) {
      exitCode = reportUsageError(err, io, wantsJson, buffered, commandNames, helpInvocation);
    } else if (
      reached.name() === "config" &&
      isInteractive({
        nonInteractiveFlag: program.opts().nonInteractive === true,
        env: io.env,
      })
    ) {
      wantsJson = resolveWantsJson(program);
      outcome = configInteractiveOutcome(await configInteractive(io.env));
      exitCode = reportOutcome(outcome, io, wantsJson);
    } else {
      exitCode = reportMissingCommand(io, wantsJson, buffered, commandNames, helpInvocation);
    }
  }

  emitPointer();
  return exitCode;
};
