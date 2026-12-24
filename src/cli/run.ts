import path from "node:path";
import { Command, CommanderError, Help, Option } from "commander";
import { LEARN_MORE, rootHelp } from "./help.js";
import { sourceFile } from "./sourceLocation.js";
import { packageVersion } from "../core/pkg.js";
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
import { cloneRepository } from "../commands/clone.js";
import { releaseUnit, type ReleaseResult } from "../commands/release.js";
import { DEFAULT_BRANCH, migrateV1, planLines, type MigrateResult } from "../commands/migrateV1.js";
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
import { addLayer, removeLayer, resolveAgents, type StackResult } from "../commands/stack.js";
import { AGENT_NAMES, type AgentName } from "../core/agents.js";
import { CONFIG_KEYS } from "../core/config.js";
import { repositoryLocation } from "../core/gitRemote.js";
import {
  loadCompiledManifest,
  saveCompiledManifest,
  COMPILED_MANIFEST_VERSION,
} from "../core/compiled.js";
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
      /** What was done before or despite the failure, reported as a success would report it. */
      partial?: { lines: Array<string>; data: Record<string, unknown> };
    };

const suggestionsFor = (message: string): Array<string> => {
  const listed = /\(Did you mean (?:one of )?(.+?)\?\)/s.exec(message)?.[1];
  return listed === undefined ? [] : listed.split(",").map((candidate) => candidate.trim());
};

/**
 * The whole command tree, freshly built.
 *
 * A fresh `Command` per call prevents mutable parser state from leaking between invocations.
 */
export const buildProgram = (io: Io, collect: (outcome: Outcome) => void): Command => {
  const program = new Command();

  program
    .name("nori-skillsets")
    .description("Manage skillsets on this machine")
    .version(packageVersion(), "-V, --version")
    .option("--json", "emit machine-readable JSON on stdout")
    .option("-n, --non-interactive", "disable interactive prompts; require all values via flags")
    // Scope options after a subcommand name to that subcommand. Each command declares `--json`,
    // and `resolveWantsJson` reads whichever command carried it.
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
    .command("clone")
    .description("Clone a backing Git repository; omit source to discover the configured registrar")
    .argument("[source]", "Git URL/path, or destination when --registrar is supplied")
    .argument("[destination]", "new checkout directory")
    .option("--registrar <url>", "discover a repository using stored nori-skillsets credentials")
    .option("--json", "emit machine-readable JSON on stdout")
    .addHelpText("after", `\nSource: ${sourceFile("commands/clone")}`)
    .action(
      async (
        source: string | undefined,
        destination: string | undefined,
        options: { registrar?: string },
      ) => {
        const result = await cloneRepository(
          {
            source: options.registrar === undefined ? source : undefined,
            destination: options.registrar === undefined ? destination : (destination ?? source),
            registrar: options.registrar,
          },
          io.env,
          io.cwd,
        );
        collect(
          result.ok
            ? { ok: true, lines: [result.path], data: { path: result.path, source: result.source } }
            : result,
        );
      },
    );

  program
    .command("release")
    .description("Tag a unit's release from the remote's main in the checkout; push it with Git")
    .argument("<unit>", "unit path: skillsets/<name>, skills/<name> or agents/<name>")
    .option("--json", "emit machine-readable JSON on stdout")
    .addHelpText(
      "after",
      "\nFetches the remote's main and release tags into the checkout the repository setting names,\n" +
        "builds the release from the remote's main, and creates the tag locally. Nothing is pushed.\n" +
        "A checkout without a remote releases its own main.\n" +
        `\nSource: ${sourceFile("commands/release")}`,
    )
    .action(async (unit: string) => {
      collect(releaseOutcome(await releaseUnit({ unit }, io.env)));
    });

  program
    .command("migrate-v1")
    .description("Copy an org's v1 registry (latest versions) into its v2 repository on a branch")
    .option(
      "--checkout <path>",
      "checkout of the org's v2 repository (default: the repository setting)",
    )
    .option("--v1-registrar <url>", "the org's v1 registrar, e.g. https://acme.noriskillsets.dev")
    .option("--branch <name>", "branch to write the migration onto", DEFAULT_BRANCH)
    .option("--base <ref>", "where a new branch starts", "main")
    .option("--dry-run", "print the per-unit plan and write nothing")
    .option("--submit", "push the branch (never main) and open a GitHub pull request")
    .option("--overwrite", "replace units edited in v2 since the last migration")
    .option("--release", "after the branch merged: publish every migrated unit, shared units first")
    .option("--json", "emit machine-readable JSON on stdout")
    .addHelpText(
      "after",
      "\nReads every skillset, skill and subagent the v1 registry lists, at its latest version, with\n" +
        "NORI_V1_TOKEN (or the v1 CLI's ~/.nori-config.json). Central-tier skillsets are skipped.\n" +
        "Writes one commit per run onto the branch; a re-run changes only what changed in v1.\n" +
        `\nSource: ${sourceFile("commands/migrateV1")}`,
    )
    .action(
      async (options: {
        checkout?: string;
        v1Registrar?: string;
        branch: string;
        base: string;
        dryRun?: boolean;
        submit?: boolean;
        overwrite?: boolean;
        release?: boolean;
      }) => {
        collect(migrateOutcome(await migrateV1(options, io.env, io.cwd)));
      },
    );

  addConfigCommand(program, io, collect);
  addStackCommands(program, io, collect);
  addInspectCommands(program, io, collect);

  return program;
};

/** The plan on stdout, one line per unit with its reasons and warnings under it. */
const migrateOutcome = (result: MigrateResult): Outcome => {
  if (!result.ok) {
    return {
      ok: false,
      code: result.code,
      message: result.message,
      exit: result.usage ? EXIT_USAGE : EXIT_FAILED,
      source: sourceFile("commands/migrateV1"),
    };
  }
  const lines =
    result.mode === "release"
      ? (result.released ?? []).map(
          (entry) => `${entry.ok ? "ok" : "FAILED"}  ${entry.unit}  ${entry.detail}`,
        )
      : planLines(result.plan);
  if (result.mode === "write") {
    lines.push(
      result.commit === null
        ? `Nothing changed on ${result.branch}.`
        : `Committed ${result.commit} on ${result.branch} in ${result.checkout}.`,
    );
    if (result.pushed) lines.push(`Pushed ${result.pushed.branch} to ${result.pushed.remote}.`);
    if (result.pullRequest)
      lines.push(
        `${result.pullRequest.created ? "Opened" : "Pull request already open:"} ${result.pullRequest.url}`,
      );
  }
  const failed = (result.released ?? []).filter((entry) => !entry.ok).length;
  if (failed > 0)
    return {
      ok: false,
      code: "RELEASE_INCOMPLETE",
      message:
        `${failed} of ${result.released?.length} migrated units are not released with their current content. ` +
        "Fix the failures above and run --release again; released units are skipped.",
      source: sourceFile("commands/migrateV1"),
      partial: { lines, data: { ...result } },
    };
  return {
    ok: true,
    lines,
    data: { ...result },
    notes: result.next,
  };
};

/** A release reports its tag on stdout, and copies it left out as notes on stderr. */
const releaseOutcome = (result: ReleaseResult): Outcome => {
  if (!result.ok) {
    return {
      ok: false,
      code: result.code,
      message: result.message,
      exit: result.usage ? EXIT_USAGE : EXIT_FAILED,
      source: sourceFile("commands/release"),
    };
  }
  const done = result.created
    ? `Created ${result.tag}.`
    : result.remote === null
      ? `${result.tag} already exists with this content.`
      : `${result.tag} already exists in this checkout.`;
  const line =
    result.remote === null
      ? done
      : `${done} Push it with: git push ${result.remote} refs/tags/${result.tag}`;
  return {
    ok: true,
    lines: [line],
    data: {
      unit: result.unit,
      version: result.version,
      tag: result.tag,
      commit: result.commit,
      created: result.created,
      warnings: result.warnings,
      remote: result.remote,
    },
    notes: result.warnings,
  };
};

const loginOutcome = (result: LoginResult): Outcome => {
  if (!result.ok) {
    return {
      ok: false,
      code: result.code,
      message: result.message,
      exit:
        result.code === "INVALID_FLAGS" ||
        result.code === "MISSING_REGISTRAR" ||
        result.code === "INVALID_API_TOKEN"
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

  config
    .command("login")
    .description("Authenticate with a registrar")
    .option("--registrar <url>", "registrar URL to authenticate against")
    .option(
      "--token <token>",
      "nori_ API key for direct authentication (nori_<org>_<64 hex chars>)",
    )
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

  config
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
    .option("--project <dir>", "set this project repository instead of the machine default")
    .argument("<key>", `setting to write; one of ${keys}`)
    .option(
      "--value <value>",
      "one value; repeat the flag for a setting that holds several",
      (value: string, seen: Array<string>) => [...seen, value],
      [] as Array<string>,
    )
    .action(async (key: string, options: { value: Array<string>; project?: string }) => {
      const values =
        key === "repository"
          ? options.value.map((value) => repositoryLocation(value, io.cwd))
          : options.value;
      if (options.project !== undefined) {
        if (key !== "repository" || values.length !== 1) {
          collect({
            ok: false,
            code: "INVALID_VALUE",
            message: "Project scope requires one repository --value.",
            exit: EXIT_USAGE,
          });
          return;
        }
        const root = path.resolve(io.cwd, options.project);
        const loaded = await loadCompiledManifest(root);
        if (loaded.status === "failed") {
          collect({ ok: false, code: loaded.code, message: loaded.message });
          return;
        }
        const targets = await resolveAgents(
          undefined,
          loaded.status === "ok" ? loaded.manifest : undefined,
          io.env,
          [],
        );
        if (!targets.ok) {
          collect({ ok: false, code: targets.code, message: targets.message });
          return;
        }
        await saveCompiledManifest(root, {
          ...(loaded.status === "ok"
            ? loaded.manifest
            : { layers: [], agents: targets.agents, files: [] }),
          manifestVersion: COMPILED_MANIFEST_VERSION,
          repository: values[0],
        });
        collect({ ok: true, lines: values, data: { key, value: values, isSet: true } });
        return;
      }
      collect(configWrite(await configSet({ key, values }, io.env)));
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

type StackFlags = {
  project?: string;
  strict?: boolean;
  agent?: Array<string>;
  local?: boolean;
  all?: boolean;
  repository?: string;
};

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

  stackCommand("layer", "Add a skillset on top of this folder's stack and recompile")
    .argument(
      "[name]",
      "skillset to add, or name@version to pin that exact release; omit to refresh all selected layers",
    )
    .option("--local", "preview working-tree sources without fetching")
    .option(
      "--repository <git-url-or-checkout>",
      "read this new layer from another repository; refreshes read it from there again",
    )
    .action(async (name: string | undefined, options: StackFlags) => {
      collect(
        stackOutcome(
          await addLayer(
            {
              root: path.resolve(io.cwd, options.project ?? "."),
              name,
              local: options.local,
              ...(options.repository === undefined
                ? {}
                : { repository: repositoryLocation(options.repository, io.cwd) }),
              agents: requestedAgents(options),
              strict: options.strict,
            },
            io.env,
          ),
        ),
      );
    });

  stackCommand("unlayer", "Remove a skillset from this folder's stack and recompile")
    .argument("[name]", "skillset to remove; removing one that is absent changes nothing")
    .option("--all", "remove all selected layers using saved ownership state")
    .action(async (name: string | undefined, options: StackFlags) => {
      if ((name === undefined) === (options.all !== true)) {
        collect({
          ok: false,
          code: "INVALID_ARGUMENT",
          message: "Use unlayer <name> or unlayer --all.",
          exit: EXIT_USAGE,
        });
        return;
      }
      collect(
        stackOutcome(
          await removeLayer(
            {
              root: path.resolve(io.cwd, options.project ?? "."),
              name,
              all: options.all,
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
              root: path.resolve(io.cwd, options.project ?? "."),
              name,
              agents: requestedAgents(options),
              assist: options.assist as AssistEngine | undefined,
            },
            io.env,
          ),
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
      data: { compiled: false, layers: [], agents: [], entries: [], counts: {} },
      notes: ["nothing has been compiled into this folder"],
    };
  }

  const notes = [
    `repository: ${result.repository ?? "legacy (select a repository to migrate)"}`,
    `layers: ${result.layers.map((layer) => `${layer.name}@${layer.version} (${layer.mode ?? "legacy"})`).join(", ")}`,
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
      repository: result.repository,
      agents: result.agents,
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
          ? `${result.path} is here, but no layer compiled it; nori-skillsets will not touch it`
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
    .description("Inspect saved repository, source modes, ownership and drift offline")
    .option("--path <path>", "inspect ownership of one project path")
    .option("--project <dir>", "project to inspect; defaults to the working directory")
    .option("--json", "emit machine-readable JSON on stdout")
    .addHelpText("after", INSPECT_SOURCE)
    .action(async (options: { project?: string; path?: string }) => {
      const root = path.resolve(io.cwd, options.project ?? ".");
      collect(
        options.path === undefined
          ? statusOutcome(await statusOf({ root }))
          : explainOutcome(await explainPath({ root, target: options.path })),
      );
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
              ...(outcome.partial === undefined ? {} : { data: outcome.partial.data }),
            },
      )}\n`,
    );
    return outcome.ok ? EXIT_OK : (outcome.exit ?? EXIT_FAILED);
  }

  if (!outcome.ok) {
    for (const line of outcome.partial?.lines ?? []) io.out(`${line}\n`);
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
