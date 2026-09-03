import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { SHELLS } from "../commands/completion.js";
import { loadCredentials, saveCredentials } from "../core/credentials.js";
import { configPath, credentialsPath } from "../core/paths.js";
import { runCli, stdoutLines, type CliResult } from "../testing/runCli.js";
import { writeSkillset } from "../testing/skillsets.js";
import { claudeEnvelope, printingStub, writeStubAgent } from "../testing/stubAgent.js";
import {
  makeTmpHome,
  makeTmpProject,
  permissionsApply,
  seedConfigFile,
  type TmpHome,
  type TmpProject,
} from "../testing/tmpHome.js";
import { CONFIG_SUBCOMMANDS, VERBS } from "../testing/verbs.js";

/** Parses stdout as a single JSON document. */
const soleJsonDocument = (result: CliResult): Record<string, unknown> => JSON.parse(result.stdout);

/** The absolute source path a help or error message claims to come from. */
const claimedSourcePath = (text: string): string | undefined =>
  /source:\s*(\/\S+)/i.exec(text)?.[1];

let tmp: TmpHome;

beforeEach(async () => {
  tmp = await makeTmpHome();
});

afterEach(async () => {
  await tmp.cleanup();
});

describe("help", () => {
  test("bare invocation succeeds instead of reporting an error", async () => {
    const result = await runCli([], tmp.env);

    expect(result.exitCode).toBe(0);
  });

  test("bare invocation explains what the tool is for", async () => {
    const result = await runCli([], tmp.env);

    expect(result.stdout).toContain("Use this CLI tool to");
  });

  test.each(VERBS)("bare invocation lists %s in its command list", async (verb) => {
    const result = await runCli([], tmp.env);

    expect(result.stdout).toMatch(new RegExp(`^\\s+${verb}\\b`, "m"));
  });

  test("bare invocation reports an existing absolute install location", async () => {
    const result = await runCli([], tmp.env);

    const claimed = /installed at:\s*(\/\S+)/i.exec(result.stdout)?.[1];
    expect(claimed).toBeDefined();
    await expect(fs.stat(claimed as string)).resolves.toBeDefined();
  });

  test("--help prints the same help as a bare invocation", async () => {
    const bare = await runCli([], tmp.env);
    const flagged = await runCli(["--help"], tmp.env);

    expect(flagged.exitCode).toBe(0);
    expect(flagged.stdout).toBe(bare.stdout);
  });

  test.each(VERBS)("%s --help describes that subcommand rather than the root", async (verb) => {
    const sub = await runCli([verb, "--help"], tmp.env);

    expect(sub.exitCode).toBe(0);
    expect(sub.stdout).toContain(`Usage: nori-skillsets ${verb}`);
  });

  test.each(VERBS)("%s --help points at an existing source file", async (verb) => {
    const result = await runCli([verb, "--help"], tmp.env);

    const claimed = claimedSourcePath(result.stdout);
    expect(claimed).toBeDefined();
    await expect(fs.stat(claimed as string)).resolves.toBeDefined();
  });

  test.each(["--version", "--description", "--owner", "--license", "--keywords"])(
    "new --help documents its %s parameter",
    async (flag) => {
      const result = await runCli(["new", "--help"], tmp.env);

      expect(result.stdout).toContain(flag);
    },
  );

  test("--help prints prose rather than JSON even when --json is requested", async () => {
    const result = await runCli(["--help", "--json"], tmp.env);

    expect(result.exitCode).toBe(0);
    expect(() => JSON.parse(result.stdout)).toThrow();
  });

  test.each([
    ...VERBS.map((verb) => ["help", verb]),
    ...CONFIG_SUBCOMMANDS.map((sub) => ["config", "help", sub]),
  ])("`%s %s %s` prints that command's help and reports success", async (...argv) => {
    // Commander raises the same code whether help was asked for or fallen back to, so treating
    // the two alike printed the help and then contradicted it with a usage error.
    const named = argv.filter((token) => token !== "help").join(" ");

    const result = await runCli(argv, tmp.env);

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain(`Usage: nori-skillsets ${named}`);
    expect(result.stderr).not.toContain("no command given");
  });

  test("--version reports the version wherever it appears in the arguments", async () => {
    const first = await runCli(["--version"], tmp.env);
    const afterAnotherFlag = await runCli(["--json", "--version"], tmp.env);

    expect(afterAnotherFlag.exitCode).toBe(0);
    expect(afterAnotherFlag.stdout).toBe(first.stdout);
  });

  test("--non-interactive is accepted as a global flag without error", async () => {
    const result = await runCli(["--non-interactive", "list"], tmp.env);

    expect(result.exitCode).toBe(0);
  });

  test("-n is accepted as the short form of --non-interactive", async () => {
    const result = await runCli(["-n", "list"], tmp.env);

    expect(result.exitCode).toBe(0);
  });
});

describe("unrecognised input", () => {
  test("an unknown command exits with the usage-error code", async () => {
    const result = await runCli(["frobnicate"], tmp.env);

    expect(result.exitCode).toBe(2);
  });

  test("an unknown command writes nothing to stdout", async () => {
    const result = await runCli(["frobnicate"], tmp.env);

    expect(result.stdout).toBe("");
  });

  test("an unknown command names what it did not understand", async () => {
    const result = await runCli(["frobnicate"], tmp.env);

    expect(result.stderr).toContain("frobnicate");
  });

  test("an unknown command enumerates the commands that do exist", async () => {
    const result = await runCli(["frobnicate"], tmp.env);

    for (const verb of VERBS) {
      expect(result.stderr).toMatch(new RegExp(`\\b${verb}\\b`));
    }
  });

  test("a near-miss command explicitly suggests the command that was meant", async () => {
    const result = await runCli(["lst"], tmp.env);

    expect(result.stderr).toMatch(/did you mean[^\n]*\blist\b/i);
  });

  test("an unknown command tells the reader how to see the interface", async () => {
    const result = await runCli(["frobnicate"], tmp.env);

    expect(result.stderr).toContain("--help");
  });

  test("an unknown command points at an existing source file to read", async () => {
    const result = await runCli(["frobnicate"], tmp.env);

    const claimed = claimedSourcePath(result.stderr);
    expect(claimed).toBeDefined();
    await expect(fs.stat(claimed as string)).resolves.toBeDefined();
  });

  test("an unknown flag exits with the usage-error code", async () => {
    const result = await runCli(["list", "--nonsense"], tmp.env);

    expect(result.exitCode).toBe(2);
  });

  test("an unknown flag shows the help for the subcommand it was given to", async () => {
    const result = await runCli(["list", "--nonsense"], tmp.env);

    expect(result.stderr).toContain("Usage: nori-skillsets list");
  });

  test("a near-miss flag explicitly suggests the flag that was meant", async () => {
    const result = await runCli(["list", "--jsonn"], tmp.env);

    expect(result.stderr).toMatch(/did you mean[^\n]*--json/i);
  });

  test("a missing required argument exits with the usage-error code", async () => {
    const result = await runCli(["new"], tmp.env);

    expect(result.exitCode).toBe(2);
  });

  test("an unknown command reports a machine-readable code under --json", async () => {
    const result = await runCli(["frobnicate", "--json"], tmp.env);

    const payload = soleJsonDocument(result);
    expect(payload.ok).toBe(false);
    expect((payload.error as Record<string, unknown>).code).toBe("UNKNOWN_COMMAND");
  });

  test("a near-miss command offers structured suggestions under --json", async () => {
    const result = await runCli(["lst", "--json"], tmp.env);

    const error = soleJsonDocument(result).error as Record<string, unknown>;
    expect(error.suggestions).toContain("list");
  });

  test("naming no command at all is a usage error, not a silent success", async () => {
    const result = await runCli(["--json"], tmp.env);

    expect(result.exitCode).toBe(2);
  });

  test("naming no command under --json still yields a parseable error document", async () => {
    const result = await runCli(["--json"], tmp.env);

    const payload = soleJsonDocument(result);
    expect(payload.ok).toBe(false);
    expect((payload.error as Record<string, unknown>).message).toBeDefined();
  });
});

describe.skipIf(!permissionsApply())("unexpected failures", () => {
  test("an unwritable cache is reported rather than crashing the process", async () => {
    await fs.chmod(tmp.home, 0o500);

    const result = await runCli(["new", "alpha"], tmp.env);

    await fs.chmod(tmp.home, 0o700);
    expect(result.exitCode).toBe(1);
    expect(result.stderr.length).toBeGreaterThan(0);
  });

  test("an unwritable cache still yields a parseable error document under --json", async () => {
    await fs.chmod(tmp.home, 0o500);

    const result = await runCli(["new", "alpha", "--json"], tmp.env);

    await fs.chmod(tmp.home, 0o700);
    const payload = soleJsonDocument(result);
    expect(payload.ok).toBe(false);
    // The message must name the path that could not be written, or there is no next action.
    expect((payload.error as Record<string, unknown>).message).toContain(tmp.home);
    expect(result.exitCode).not.toBe(0);
  });
});

describe("version", () => {
  test("reports the version this package actually declares", async () => {
    const declared = JSON.parse(
      await fs.readFile(new URL("../../package.json", import.meta.url), "utf8"),
    ).version;

    const result = await runCli(["--version"], tmp.env);

    expect(result.exitCode).toBe(0);
    expect(result.stdout.trim()).toBe(declared);
  });
});

describe("learn-more pointer", () => {
  test("goes to stderr on success, leaving stdout free of it", async () => {
    await runCli(["new", "alpha"], tmp.env);

    const result = await runCli(["list"], tmp.env);

    expect(stdoutLines(result)).toEqual(["alpha"]);
    expect(result.stderr).toContain("learn more");
    expect(result.stdout).not.toContain("learn more");
  });

  test("the pointer appears exactly once per invocation", async () => {
    const result = await runCli(["dir"], tmp.env);

    expect(result.stderr.split("learn more")).toHaveLength(2);
  });

  test("a failing command prints the pointer too", async () => {
    const result = await runCli(["frobnicate"], tmp.env);

    expect(result.stderr).toContain("learn more");
  });

  test("the pointer is suppressed under --json so machine output stays clean", async () => {
    const result = await runCli(["dir", "--json"], tmp.env);

    expect(result.stderr).not.toContain("learn more");
  });
});

describe("dir", () => {
  test("prints a single path and succeeds", async () => {
    const result = await runCli(["dir"], tmp.env);

    expect(result.exitCode).toBe(0);
    expect(stdoutLines(result)).toHaveLength(1);
  });

  test("prints the directory that new actually writes into", async () => {
    const printed = stdoutLines(await runCli(["dir"], tmp.env))[0] as string;

    await runCli(["new", "alpha"], tmp.env);

    await expect(fs.stat(path.join(printed, "alpha", "nori.json"))).resolves.toBeDefined();
  });

  test("reports the same directory under --json as it does in prose", async () => {
    const prose = stdoutLines(await runCli(["dir"], tmp.env))[0] as string;

    const result = await runCli(["dir", "--json"], tmp.env);

    const payload = soleJsonDocument(result);
    expect(payload.ok).toBe(true);
    expect((payload.data as Record<string, unknown>).dir).toBe(prose);
  });
});

describe("new", () => {
  test("succeeds and reports where it put the new unit", async () => {
    const result = await runCli(["new", "alpha"], tmp.env);

    expect(result.exitCode).toBe(0);
    const printed = stdoutLines(result)[0] as string;
    await expect(fs.stat(path.join(printed, "nori.json"))).resolves.toBeDefined();
  });

  test("accepts every optional field as a flag, with no prompting", async () => {
    const result = await runCli(
      [
        "new",
        "alpha",
        "--version",
        "2.1.0",
        "--description",
        "does a thing",
        "--owner",
        "jane@corp.com",
        "--license",
        "Apache-2.0",
        "--keywords",
        "one,two",
      ],
      tmp.env,
    );

    expect(result.exitCode).toBe(0);
    const printed = stdoutLines(result)[0] as string;
    const manifest = JSON.parse(await fs.readFile(path.join(printed, "nori.json"), "utf8"));
    expect(manifest).toMatchObject({
      version: "2.1.0",
      description: "does a thing",
      owner: "jane@corp.com",
      license: "Apache-2.0",
      keywords: ["one", "two"],
    });
  });

  test("reports the created unit under --json", async () => {
    const result = await runCli(["new", "alpha", "--json"], tmp.env);

    const payload = soleJsonDocument(result);
    expect(payload.ok).toBe(true);
    const data = payload.data as { name: string; dir: string };
    expect(data.name).toBe("alpha");
    await expect(fs.stat(path.join(data.dir, "nori.json"))).resolves.toBeDefined();
  });

  test("treats --json as a flag value when it follows a value-taking option", async () => {
    const result = await runCli(["new", "alpha", "--description", "--json"], tmp.env);

    expect(result.exitCode).toBe(0);
    const printed = stdoutLines(result)[0] as string;
    expect(printed).not.toContain("{");
    const manifest = JSON.parse(await fs.readFile(path.join(printed, "nori.json"), "utf8"));
    expect(manifest.description).toBe("--json");
  });

  test("reports a rejected name as a usage error", async () => {
    const result = await runCli(["new", "My Skillset"], tmp.env);

    expect(result.exitCode).toBe(2);
    expect(result.stderr).toMatch(/lowercase|uppercase/i);
  });

  test("reports a name collision as a runtime failure", async () => {
    await runCli(["new", "alpha"], tmp.env);

    const result = await runCli(["new", "alpha"], tmp.env);

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("alpha");
  });

  test("reports a name collision under --json with a machine-readable code", async () => {
    await runCli(["new", "alpha"], tmp.env);

    const result = await runCli(["new", "alpha", "--json"], tmp.env);

    const payload = soleJsonDocument(result);
    expect(payload.ok).toBe(false);
    expect((payload.error as Record<string, unknown>).code).toBe("ALREADY_EXISTS");
  });
});

describe("list", () => {
  test("succeeds with no output when nothing is installed", async () => {
    const result = await runCli(["list"], tmp.env);

    expect(result.exitCode).toBe(0);
    expect(stdoutLines(result)).toEqual([]);
  });

  test("reports each unit's name, version and type under --json", async () => {
    await runCli(["new", "alpha", "--version", "1.2.0"], tmp.env);

    const result = await runCli(["list", "--json"], tmp.env);

    const payload = soleJsonDocument(result);
    expect(payload.ok).toBe(true);
    expect((payload.data as Record<string, unknown>).units).toEqual([
      { name: "alpha", version: "1.2.0", type: "skillset" },
    ]);
  });

  test("accepts --json after the subcommand, the way an agent writes it", async () => {
    await runCli(["new", "alpha", "--version", "1.2.0"], tmp.env);

    const afterVerb = await runCli(["list", "--json"], tmp.env);
    const beforeVerb = await runCli(["--json", "list"], tmp.env);

    expect(afterVerb.exitCode).toBe(0);
    expect(afterVerb.stdout).toContain("alpha");
    expect(afterVerb.stdout).toBe(beforeVerb.stdout);
  });

  test("still succeeds and lists healthy units when one manifest is broken", async () => {
    await runCli(["new", "healthy"], tmp.env);
    const brokenDir = path.join(stdoutLines(await runCli(["dir"], tmp.env))[0] as string, "broken");
    await fs.mkdir(brokenDir, { recursive: true });
    await fs.writeFile(path.join(brokenDir, "nori.json"), "{ not json", "utf8");

    const result = await runCli(["list"], tmp.env);

    expect(result.exitCode).toBe(0);
    expect(stdoutLines(result)).toEqual(["healthy"]);
    expect(result.stderr).toContain("broken");
  });

  test("keeps stdout a single clean JSON document when a manifest is broken", async () => {
    await runCli(["new", "healthy"], tmp.env);
    const brokenDir = path.join(stdoutLines(await runCli(["dir"], tmp.env))[0] as string, "broken");
    await fs.mkdir(brokenDir, { recursive: true });
    await fs.writeFile(path.join(brokenDir, "nori.json"), "{ not json", "utf8");

    const result = await runCli(["list", "--json"], tmp.env);

    expect(result.exitCode).toBe(0);
    const payload = soleJsonDocument(result);
    expect((payload.data as Record<string, unknown>).units).toEqual([
      { name: "healthy", version: "1.0.0", type: "skillset" },
    ]);
    expect(JSON.stringify((payload.data as Record<string, unknown>).problems)).toContain("broken");
  });
});

describe("config", () => {
  test("reports the default target before anyone has chosen one", async () => {
    const result = await runCli(["config", "list"], tmp.env);

    expect(result.exitCode).toBe(0);
    expect(stdoutLines(result)).toEqual(["agents=claude"]);
  });

  test("prints one value per line, so a shell loop can consume it", async () => {
    await runCli(["config", "set", "agents", "--value", "codex", "--value", "cursor"], tmp.env);

    const result = await runCli(["config", "get", "agents"], tmp.env);

    expect(result.exitCode).toBe(0);
    expect(stdoutLines(result)).toEqual(["codex", "cursor"]);
  });

  test("reports the value and whether it was chosen, together, under --json", async () => {
    const result = await runCli(["config", "get", "agents", "--json"], tmp.env);

    expect(result.exitCode).toBe(0);
    const payload = soleJsonDocument(result);
    expect(payload.ok).toBe(true);
    expect(payload.data).toMatchObject({ key: "agents", value: ["claude"], isSet: false });
  });

  test("a key that was never set still succeeds and prints its default", async () => {
    const result = await runCli(["config", "get", "agents"], tmp.env);

    expect(result.exitCode).toBe(0);
    expect(stdoutLines(result)).toEqual(["claude"]);
  });

  test("a key that does not exist is a usage error naming the keys that do", async () => {
    const result = await runCli(["config", "get", "agentz"], tmp.env);

    // Usage, not failure: the set of keys could have been listed up front, so exit 2 is what
    // separates a mistyped argument from a command that ran and could not do its job.
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain("agents");
  });

  test("removing a target drops it from what later reads report", async () => {
    await runCli(["config", "set", "agents", "--value", "claude", "--value", "codex"], tmp.env);

    await runCli(["config", "remove", "agents", "--value", "claude"], tmp.env);

    expect(stdoutLines(await runCli(["config", "get", "agents"], tmp.env))).toEqual(["codex"]);
  });

  test("lists a multi-valued key on one line, keyed, so the output stays one line per key", async () => {
    await runCli(["config", "set", "agents", "--value", "codex", "--value", "cursor"], tmp.env);

    const result = await runCli(["config", "list"], tmp.env);

    expect(stdoutLines(result)).toEqual(["agents=codex,cursor"]);
  });

  test("keys its listing by name under --json, so a reader can index straight into it", async () => {
    const result = await runCli(["config", "list", "--json"], tmp.env);

    const data = soleJsonDocument(result).data as Record<string, Record<string, unknown>>;
    expect(data.agents).toMatchObject({ value: ["claude"], isSet: false });
  });

  test("reports a value it does not recognise without hiding the value itself", async () => {
    await seedConfigFile(tmp, JSON.stringify({ agents: ["claude", "antigravity"] }));

    const result = await runCli(["config", "get", "agents"], tmp.env);

    expect(stdoutLines(result)).toEqual(["claude", "antigravity"]);
    expect(result.stderr).toContain("antigravity");
  });

  test("a rejected value offers structured suggestions under --json", async () => {
    const result = await runCli(["config", "set", "agents", "--value", "claud", "--json"], tmp.env);

    expect(result.exitCode).toBe(2);
    const error = soleJsonDocument(result).error as Record<string, unknown>;
    expect(error.suggestions).toContain("claude");
  });

  test("naming no subcommand names config's own subcommands, not the root's", async () => {
    const result = await runCli(["config"], tmp.env);

    // Commander's own help happens to list them too, so the guidance line has to be read
    // specifically: it is the part that would otherwise offer `new`, `list` and `dir` here.
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toMatch(/expected one of[^\n]*\bunset\b/);
    expect(result.stderr).not.toMatch(/expected one of[^\n]*\bdir\b/);
  });

  test("a near-miss subcommand suggests the subcommand that was meant", async () => {
    const result = await runCli(["config", "gett", "agents"], tmp.env);

    expect(result.exitCode).toBe(2);
    expect(result.stderr).toMatch(/did you mean[^\n]*\bget\b/i);
  });

  test("offers config's subcommands, not the root's, after a mistyped one", async () => {
    const result = await runCli(["config", "gett", "agents"], tmp.env);

    expect(result.stderr).toMatch(/Available commands:[^\n]*\bunset\b/);
    expect(result.stderr).not.toMatch(/Available commands:[^\n]*\bdir\b/);
  });

  test("points at the help for the command that failed, not only the root's", async () => {
    const result = await runCli(["config", "gett", "agents"], tmp.env);

    expect(result.stderr).toContain("nori-skillsets config --help");
  });

  test("a config subcommand's help points at an existing source file", async () => {
    const result = await runCli(["config", "get", "--help"], tmp.env);

    expect(result.exitCode).toBe(0);
    const claimed = claimedSourcePath(result.stdout);
    expect(claimed).toBeDefined();
    await expect(fs.stat(claimed as string)).resolves.toBeDefined();
  });

  test("survives --json arriving before the key, the way an agent may write it", async () => {
    const trailing = await runCli(["config", "get", "agents", "--json"], tmp.env);
    const leading = await runCli(["config", "get", "--json", "agents"], tmp.env);

    expect(leading.exitCode).toBe(0);
    expect(leading.stdout).toBe(trailing.stdout);
  });

  test("adding a target that is already chosen reports that it changed nothing", async () => {
    await runCli(["config", "add", "agents", "--value", "codex"], tmp.env);

    const result = await runCli(["config", "add", "agents", "--value", "codex", "--json"], tmp.env);

    expect(result.exitCode).toBe(0);
    // `changed` is how a caller tells a no-op from a write, so it is the assertion that fails if
    // the write were made unconditionally.
    expect(soleJsonDocument(result).data).toMatchObject({
      changed: false,
      value: ["claude", "codex"],
    });
  });

  test("reports what it wrote and where, so a caller need not read back", async () => {
    const result = await runCli(["config", "set", "agents", "--value", "codex", "--json"], tmp.env);

    expect(soleJsonDocument(result).data).toMatchObject({
      key: "agents",
      value: ["codex"],
      isSet: true,
      changed: true,
      path: configPath(tmp.env),
    });
  });

  test("unsetting restores the default", async () => {
    await runCli(["config", "set", "agents", "--value", "codex"], tmp.env);

    await runCli(["config", "unset", "agents"], tmp.env);

    expect(stdoutLines(await runCli(["config", "get", "agents"], tmp.env))).toEqual(["claude"]);
  });

  test("a broken config file is a runtime failure that names the file", async () => {
    const file = await seedConfigFile(tmp, "{ not json");

    const result = await runCli(["config", "get", "agents"], tmp.env);

    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain(file);
  });
});

describe.skipIf(!permissionsApply())("config against an unwritable home", () => {
  test("reports the failure rather than crashing the process", async () => {
    await fs.chmod(tmp.home, 0o500);

    const result = await runCli(["config", "set", "agents", "--value", "codex"], tmp.env);

    await fs.chmod(tmp.home, 0o700);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain(configPath(tmp.env));
  });
});

/** A project to compile into, plus a one-skill skillset called `alpha` in the cache. */
const seedCompile = async (): Promise<TmpProject> => {
  await writeSkillset(tmp, "alpha", {
    instructions: "alpha instructions\n",
    inlinedSkills: { alpha: { "SKILL.md": "alpha skill\n" } },
  });
  return makeTmpProject();
};

describe("switch", () => {
  let project: TmpProject;

  beforeEach(async () => {
    project = await seedCompile();
  });

  afterEach(async () => {
    await project.cleanup();
  });

  test("compiles into the folder named by --project", async () => {
    const result = await runCli(["switch", "alpha", "--project", project.root], tmp.env);

    expect(result.exitCode).toBe(0);
    await expect(
      fs.readFile(path.join(project.root, ".claude", "skills", "alpha", "SKILL.md"), "utf8"),
    ).resolves.toBe("alpha skill\n");
  });

  test("lists the paths it wrote, one per line, so the output can be piped", async () => {
    const result = await runCli(["switch", "alpha", "--project", project.root], tmp.env);

    expect(stdoutLines(result).sort()).toEqual([
      ".claude/skills/alpha/SKILL.md",
      ".claude/skills/nori-skillsets/SKILL.md",
      "CLAUDE.md",
    ]);
  });

  test("--json reports the stack and every outcome bucket in one document", async () => {
    const result = await runCli(["switch", "alpha", "--project", project.root, "--json"], tmp.env);

    expect(soleJsonDocument(result)).toMatchObject({
      ok: true,
      data: {
        layers: ["alpha"],
        written: [
          ".claude/skills/alpha/SKILL.md",
          ".claude/skills/nori-skillsets/SKILL.md",
          "CLAUDE.md",
        ],
        unchanged: [],
        removed: [],
        kept: [],
        refusals: [],
      },
    });
  });

  test("--agent compiles for that target only", async () => {
    await runCli(["switch", "alpha", "--project", project.root, "--agent", "codex"], tmp.env);

    await expect(
      fs.stat(path.join(project.root, ".agents", "skills", "alpha", "SKILL.md")),
    ).resolves.toBeDefined();
    await expect(
      fs.stat(path.join(project.root, ".claude", "skills", "alpha", "SKILL.md")),
    ).rejects.toThrow();
  });

  test("--strict fails the run rather than choosing between two layers", async () => {
    await writeSkillset(tmp, "beta", { inlinedSkills: { alpha: { "SKILL.md": "a rival\n" } } });

    const result = await runCli(
      ["switch", "alpha", "beta", "--project", project.root, "--strict", "--json"],
      tmp.env,
    );

    expect(result.exitCode).toBe(1);
    expect((soleJsonDocument(result).error as Record<string, unknown>).code).toBe(
      "STRICT_CONFLICT",
    );
  });

  test("names a skillset that is not in the cache, and suggests the nearest", async () => {
    const result = await runCli(["switch", "alpah", "--project", project.root, "--json"], tmp.env);

    expect(result.exitCode).toBe(1);
    expect((soleJsonDocument(result).error as Record<string, unknown>).suggestions).toEqual([
      "alpha",
    ]);
  });

  test("reports a refused path without failing the run", async () => {
    // A refusal is the designed outcome of edit detection, not an error: exiting non-zero for an
    // expected outcome teaches a caller to write `|| true`, which then swallows the real failures.
    await runCli(["switch", "alpha", "--project", project.root], tmp.env);
    await fs.writeFile(
      path.join(project.root, ".claude", "skills", "alpha", "SKILL.md"),
      "I changed this\n",
      "utf8",
    );

    const result = await runCli(["switch", "alpha", "--project", project.root, "--json"], tmp.env);

    expect(result.exitCode).toBe(0);
    const data = soleJsonDocument(result).data as Record<string, unknown>;
    expect((data.refusals as Array<{ path: string }>).map((refusal) => refusal.path)).toEqual([
      ".claude/skills/alpha/SKILL.md",
    ]);
  });

  test("keeps a refusal on stderr, leaving stdout the list of paths it did write", async () => {
    await writeSkillset(tmp, "beta", { inlinedSkills: { beta: { "SKILL.md": "beta skill\n" } } });
    await runCli(["switch", "alpha", "--project", project.root], tmp.env);
    await fs.writeFile(
      path.join(project.root, ".claude", "skills", "alpha", "SKILL.md"),
      "I changed this\n",
      "utf8",
    );

    const result = await runCli(["switch", "alpha", "beta", "--project", project.root], tmp.env);

    expect(result.stderr).toContain("refused");
    expect(stdoutLines(result)).toEqual([".claude/skills/beta/SKILL.md"]);
  });
});

describe("clear", () => {
  let project: TmpProject;

  beforeEach(async () => {
    project = await seedCompile();
  });

  afterEach(async () => {
    await project.cleanup();
  });

  test("removes what switch wrote while leaving the stack able to restore it", async () => {
    // The distinguishing assertion is the restore: a `clear` wired to an empty switch would pass
    // the deletion half and then have nothing to put back.
    await runCli(["switch", "alpha", "--project", project.root], tmp.env);

    const result = await runCli(["clear", "--project", project.root], tmp.env);

    expect(result.exitCode).toBe(0);
    await expect(
      fs.stat(path.join(project.root, ".claude", "skills", "alpha", "SKILL.md")),
    ).rejects.toThrow();

    await runCli(["switch", "--project", project.root], tmp.env);
    await expect(
      fs.stat(path.join(project.root, ".claude", "skills", "alpha", "SKILL.md")),
    ).resolves.toBeDefined();
  });

  test("--purge forgets the stack, so a later switch has nothing to restore", async () => {
    await runCli(["switch", "alpha", "--project", project.root], tmp.env);

    await runCli(["clear", "--project", project.root, "--purge"], tmp.env);

    const restored = await runCli(["switch", "--project", project.root, "--json"], tmp.env);
    expect(restored.exitCode).toBe(1);
    expect((soleJsonDocument(restored).error as Record<string, unknown>).code).toBe("NO_STACK");
  });
});

describe("layer and unlayer", () => {
  let project: TmpProject;

  beforeEach(async () => {
    project = await seedCompile();
    await writeSkillset(tmp, "beta", { inlinedSkills: { beta: { "SKILL.md": "beta skill\n" } } });
  });

  afterEach(async () => {
    await project.cleanup();
  });

  test("layer adds to what is already compiled there", async () => {
    await runCli(["switch", "alpha", "--project", project.root], tmp.env);

    const result = await runCli(["layer", "beta", "--project", project.root, "--json"], tmp.env);

    expect((soleJsonDocument(result).data as Record<string, unknown>).layers).toEqual([
      "alpha",
      "beta",
    ]);
    await expect(
      fs.stat(path.join(project.root, ".claude", "skills", "alpha", "SKILL.md")),
    ).resolves.toBeDefined();
  });

  test("unlayer takes one back off and deletes what it had contributed", async () => {
    await runCli(["switch", "alpha", "beta", "--project", project.root], tmp.env);

    const result = await runCli(["unlayer", "beta", "--project", project.root, "--json"], tmp.env);

    expect((soleJsonDocument(result).data as Record<string, unknown>).layers).toEqual(["alpha"]);
    await expect(
      fs.stat(path.join(project.root, ".claude", "skills", "beta", "SKILL.md")),
    ).rejects.toThrow();
  });
});

describe("status", () => {
  let project: TmpProject;

  beforeEach(async () => {
    project = await seedCompile();
    await runCli(["switch", "alpha", "--project", project.root], tmp.env);
  });

  afterEach(async () => {
    await project.cleanup();
  });

  test("puts one record per compiled path on stdout, with the path last", async () => {
    // Paths can contain spaces, so anything after the path in a line cannot be parsed reliably.
    const result = await runCli(["status", "--project", project.root], tmp.env);

    expect(result.exitCode).toBe(0);
    expect(stdoutLines(result)).toContain("unchanged\talpha\t.claude/skills/alpha/SKILL.md");
  });

  test("keeps the summary off stdout so the records stay parseable", async () => {
    const result = await runCli(["status", "--project", project.root], tmp.env);

    expect(result.stdout).not.toContain("alpha@1.0.0");
    expect(result.stderr).toContain("alpha@1.0.0");
  });

  test("--json reports the stack, the targets and every path in one document", async () => {
    const result = await runCli(["status", "--project", project.root, "--json"], tmp.env);

    const data = soleJsonDocument(result).data as Record<string, unknown>;
    expect(data).toMatchObject({ compiled: true, agents: ["claude"] });
    expect((data.layers as Array<{ name: string }>).map((layer) => layer.name)).toEqual(["alpha"]);
    expect(data.entries).toContainEqual(
      expect.objectContaining({ path: ".claude/skills/alpha/SKILL.md", state: "unchanged" }),
    );
  });

  test("still succeeds after somebody edits a compiled file", async () => {
    await fs.writeFile(
      path.join(project.root, ".claude", "skills", "alpha", "SKILL.md"),
      "I changed this\n",
      "utf8",
    );

    const result = await runCli(["status", "--project", project.root], tmp.env);

    expect(result.exitCode).toBe(0);
    expect(stdoutLines(result)).toContain("edited\talpha\t.claude/skills/alpha/SKILL.md");
  });
});

describe("init", () => {
  let project: TmpProject;

  beforeEach(async () => {
    project = await makeTmpProject();
    await fs.mkdir(path.join(project.root, ".claude", "skills", "alpha"), { recursive: true });
    await fs.writeFile(
      path.join(project.root, ".claude", "skills", "alpha", "SKILL.md"),
      "# alpha\n",
      "utf8",
    );
    await fs.writeFile(path.join(project.root, "CLAUDE.md"), "Run the tests.\n", "utf8");
  });

  afterEach(async () => {
    await project.cleanup();
  });

  test("says what it took on stderr, keeping stdout to the one path a caller wants", async () => {
    const result = await runCli(["init", "adopted", "--project", project.root], tmp.env);

    expect(result.stderr).toContain("alpha");
    expect(stdoutLines(result)).toEqual([path.join(tmp.home, "skillsets", "adopted")]);
  });

  test("--json reports the skillset and what was adopted in one document", async () => {
    const result = await runCli(["init", "adopted", "--project", project.root, "--json"], tmp.env);

    const data = soleJsonDocument(result).data as Record<string, unknown>;
    expect(data).toMatchObject({ name: "adopted", agents: ["claude"] });
    expect(data.adopted).toMatchObject({
      skills: ["alpha"],
      subagents: [],
      commands: [],
      instructions: true,
    });
  });

  test("--json says so when there was no instruction file to take", async () => {
    await fs.rm(path.join(project.root, "CLAUDE.md"));

    const result = await runCli(["init", "adopted", "--project", project.root, "--json"], tmp.env);

    expect((soleJsonDocument(result).data as Record<string, unknown>).adopted).toMatchObject({
      instructions: false,
    });
  });

  test("points at claude when asked for an agent that does not exist", async () => {
    const result = await runCli(
      ["init", "adopted", "--project", project.root, "--agent", "clade"],
      tmp.env,
    );

    expect(result.exitCode).toBe(2);
    // The failure message already enumerates every agent, so only the suggestion line proves the
    // did-you-mean ran at all.
    expect(result.stderr).toMatch(/did you mean[^\n]*\bclaude\b/i);
  });

  test("refuses as usage when given neither a name nor something to ask", async () => {
    // Both halves of the name are now optional to commander, so the CLI has to say this itself.
    const result = await runCli(["init", "--project", project.root], tmp.env);

    expect(result.exitCode).toBe(2);
    expect(result.stderr).toMatch(/name/i);
  });

  test("--json says which name the agent supplied and which the user did", async () => {
    // The distinction is the whole point of the block: a caller has to be able to tell a name it
    // chose from one a model invented.
    const agentDir = await fs.mkdtemp(path.join(os.tmpdir(), "nori-run-agent-"));
    try {
      const command = await writeStubAgent(
        agentDir,
        "agent",
        printingStub(claudeEnvelope('{"name":"from-agent","description":"chosen"}')),
      );
      const env = {
        ...tmp.env,
        PATH: process.env.PATH,
        NORI_ASSIST_COMMAND: `'${command}'`,
        NORI_ASSIST_TIMEOUT_MS: "5000",
      };

      const chosen = await runCli(["init", "--project", project.root, "--assist", "--json"], env);

      const data = soleJsonDocument(chosen).data as Record<string, unknown>;
      expect(data).toMatchObject({ name: "from-agent" });
      expect(data.assist).toMatchObject({ engine: "claude", name: "from-agent" });
    } finally {
      await fs.rm(agentDir, { recursive: true, force: true });
    }
  });

  test("--json still parses, and still adopts, when the agent could not be run", async () => {
    // Principle 7 in the machine-readable form: a caller parsing this must not have to handle a
    // document that is not there.
    const result = await runCli(
      ["init", "typed", "--project", project.root, "--assist", "--json"],
      { ...tmp.env, NORI_ASSIST_COMMAND: path.join(os.tmpdir(), "nori-absent-agent") },
    );

    expect(result.exitCode).toBe(0);
    const data = soleJsonDocument(result).data as Record<string, unknown>;
    expect(data).toMatchObject({ name: "typed" });
    expect((data.assist as Record<string, unknown>).name).toBeUndefined();
    expect((data.assist as { notes: Array<string> }).notes.length).toBeGreaterThan(0);
  });

  test("names the engines it will accept when asked for one it will not", async () => {
    const result = await runCli(
      ["init", "adopted", "--project", project.root, "--assist", "clode"],
      tmp.env,
    );

    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain("codex");
    expect(result.stderr).toMatch(/did you mean[^\n]*\bclaude\b/i);
  });

  test("refuses a compile target that is not an engine it can ask", async () => {
    // The engine list and the agent list are different sets, and `cursor` is in exactly one of
    // them. An implementation that routes this through the agent validator accepts it.
    const result = await runCli(
      ["init", "adopted", "--project", project.root, "--assist", "cursor"],
      tmp.env,
    );

    expect(result.exitCode).toBe(2);
  });
});

describe("explain", () => {
  let project: TmpProject;

  beforeEach(async () => {
    project = await seedCompile();
    await runCli(["switch", "alpha", "--project", project.root], tmp.env);
  });

  afterEach(async () => {
    await project.cleanup();
  });

  test("names the layer that owns a compiled file", async () => {
    const result = await runCli(
      ["explain", ".claude/skills/alpha/SKILL.md", "--project", project.root],
      tmp.env,
    );

    expect(result.exitCode).toBe(0);
    expect(stdoutLines(result)).toEqual([
      "alpha@1.0.0\tfile\tunchanged\t.claude/skills/alpha/SKILL.md",
    ]);
  });

  test("succeeds with nothing on stdout for a path nori did not write", async () => {
    await fs.writeFile(path.join(project.root, "README.md"), "mine\n", "utf8");

    const result = await runCli(["explain", "README.md", "--project", project.root], tmp.env);

    expect(result.exitCode).toBe(0);
    expect(stdoutLines(result)).toEqual([]);
    expect(result.stderr).toContain("README.md");
  });

  test("--json says whether an unowned path is even there", async () => {
    const result = await runCli(
      ["explain", "nowhere.md", "--project", project.root, "--json"],
      tmp.env,
    );

    expect(soleJsonDocument(result)).toMatchObject({
      ok: true,
      data: { exists: false, owners: [] },
    });
  });

  test("prints one line per layer holding a block in a shared file", async () => {
    await writeSkillset(tmp, "beta", {
      instructions: "beta instructions\n",
      inlinedSkills: { beta: { "SKILL.md": "beta skill\n" } },
    });
    await runCli(["switch", "alpha", "beta", "--project", project.root], tmp.env);

    const result = await runCli(["explain", "CLAUDE.md", "--project", project.root], tmp.env);

    expect(stdoutLines(result)).toEqual([
      "alpha@1.0.0\tblock\tunchanged\tCLAUDE.md",
      "beta@1.0.0\tblock\tunchanged\tCLAUDE.md",
    ]);
  });

  test("is a usage error when no path is given", async () => {
    const result = await runCli(["explain", "--project", project.root], tmp.env);

    // Asserting the reason, not just the code: an `explain` that was never registered would also
    // exit 2, as an unknown command.
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain("missing required argument");
  });
});

describe("the bundled meta-skill", () => {
  /** Every `nori-skillsets <verb>` the shipped skill body tells an agent to run. */
  const verbsMentioned = async (): Promise<Array<string>> => {
    const body = await fs.readFile(
      fileURLToPath(new URL("../../assets/meta-skill/SKILL.md", import.meta.url)),
      "utf8",
    );
    return [
      ...new Set([...body.matchAll(/nori-skillsets ([a-z][a-z-]*)/g)].map((m) => m[1] as string)),
    ];
  };

  test("only tells an agent to run verbs this CLI actually has", async () => {
    // The reason the body is a pointer document rather than an enumeration: a skill that names a
    // verb the CLI does not have sends the agent down a path that exits 2, and nothing else in the
    // suite would notice. Checked by invoking each one rather than against a list kept here.
    const verbs = await verbsMentioned();

    expect(verbs.length).toBeGreaterThan(0);
    for (const verb of verbs) {
      const result = await runCli([verb, "--help"], tmp.env);

      expect({ verb, exitCode: result.exitCode }).toEqual({ verb, exitCode: 0 });
    }
  });
});

describe("explain, asked about the skill nori compiles in itself", () => {
  let project: TmpProject;

  beforeEach(async () => {
    project = await seedCompile();
  });

  afterEach(async () => {
    await project.cleanup();
  });

  test("names nori as the owner, with no version, since it is not a cache entry", async () => {
    // The one owner that ever takes the no-version branch of the rendered line, and the path the
    // shipped skill most invites an agent to run `explain` on.
    await runCli(["switch", "alpha", "--project", project.root], tmp.env);

    const result = await runCli(
      ["explain", ".claude/skills/nori-skillsets/SKILL.md", "--project", project.root],
      tmp.env,
    );

    expect(result.exitCode).toBe(0);
    expect(stdoutLines(result)).toEqual([
      "nori\tfile\tunchanged\t.claude/skills/nori-skillsets/SKILL.md",
    ]);
  });
});

describe("the name of the built-in layer", () => {
  test("is refused as a skillset name, with the reason a reader can act on", async () => {
    const result = await runCli(["new", "nori", "--json"], tmp.env);

    expect(result.exitCode).toBe(2);
    const error = soleJsonDocument(result).error as Record<string, unknown>;
    expect(String(error.message)).toMatch(/reserved|built-in/i);
  });
});

describe("fork", () => {
  test("prints the new cache directory and nothing else, so it can be substituted", async () => {
    await writeSkillset(tmp, "alpha", { instructions: "alpha instructions\n" });

    const result = await runCli(["fork", "alpha", "beta"], tmp.env);

    expect(result.exitCode).toBe(0);
    const printed = stdoutLines(result);
    expect(printed).toHaveLength(1);
    await expect(fs.readFile(path.join(printed[0] as string, "AGENTS.md"), "utf8")).resolves.toBe(
      "alpha instructions\n",
    );
  });

  test("reports the source it copied on stderr, where it cannot corrupt the path", async () => {
    await writeSkillset(tmp, "alpha", { version: "2.7.3" });

    const result = await runCli(["fork", "alpha", "beta"], tmp.env);

    expect(result.stderr).toContain("alpha@2.7.3");
  });

  test("names the owner it dropped, rather than dropping it silently", async () => {
    await writeSkillset(tmp, "alpha", {
      rawManifest: `${JSON.stringify({
        name: "alpha",
        version: "1.0.0",
        type: "skillset",
        owner: "jane@corp.com",
      })}\n`,
    });

    const result = await runCli(["fork", "alpha", "beta"], tmp.env);

    expect(result.stderr).toContain("owner");
  });

  test("reports the same directory under --json as it does in prose", async () => {
    await writeSkillset(tmp, "alpha", { version: "2.7.3" });

    const prose = await runCli(["fork", "alpha", "beta"], tmp.env);
    const json = await runCli(["fork", "alpha", "gamma", "--json"], tmp.env);

    const data = soleJsonDocument(json).data as Record<string, unknown>;
    expect(data).toMatchObject({ name: "gamma", source: "alpha", sourceVersion: "2.7.3" });
    expect(String(data.dir)).toBe(
      path.join(path.dirname(stdoutLines(prose)[0] as string), "gamma"),
    );
  });

  test("starts the fork at its own first version", async () => {
    await writeSkillset(tmp, "alpha", { version: "2.7.3" });

    const result = await runCli(["fork", "alpha", "beta"], tmp.env);

    const manifest = JSON.parse(
      await fs.readFile(path.join(stdoutLines(result)[0] as string, "nori.json"), "utf8"),
    );
    expect(manifest).toMatchObject({ name: "beta", version: "1.0.0" });
  });

  test("sets the version it was given rather than starting a new series", async () => {
    await writeSkillset(tmp, "alpha", { version: "2.7.3" });

    const result = await runCli(["fork", "alpha", "beta", "--version", "2.7.4"], tmp.env);

    expect(result.exitCode).toBe(0);
    const manifest = JSON.parse(
      await fs.readFile(path.join(stdoutLines(result)[0] as string, "nori.json"), "utf8"),
    );
    expect(manifest.version).toBe("2.7.4");
  });

  test("reports a missing source as a run that failed, with a suggestion", async () => {
    await writeSkillset(tmp, "alpha");

    const result = await runCli(["fork", "alpah", "beta", "--json"], tmp.env);

    expect(result.exitCode).toBe(1);
    const error = soleJsonDocument(result).error as Record<string, unknown>;
    expect(error.code).toBe("SOURCE_NOT_FOUND");
    expect(error.suggestions).toContain("alpha");
  });

  test("reports a name already taken as a run that failed", async () => {
    await writeSkillset(tmp, "alpha");
    await writeSkillset(tmp, "beta");

    const result = await runCli(["fork", "alpha", "beta", "--json"], tmp.env);

    expect(result.exitCode).toBe(1);
    expect((soleJsonDocument(result).error as Record<string, unknown>).code).toBe("ALREADY_EXISTS");
  });

  test("reports an unusable new name as a usage error, naming what was wrong", async () => {
    await writeSkillset(tmp, "alpha");

    const result = await runCli(["fork", "alpha", "Beta", "--json"], tmp.env);

    expect(result.exitCode).toBe(2);
    expect((soleJsonDocument(result).error as Record<string, unknown>).code).toBe("INVALID_NAME");
  });
});

describe("edit", () => {
  let project: TmpProject;

  beforeEach(async () => {
    project = await makeTmpProject();
  });

  afterEach(async () => {
    await project.cleanup();
  });

  test("prints the directory of the skillset it was asked about, and nothing else", async () => {
    const dir = await writeSkillset(tmp, "alpha");

    const result = await runCli(["edit", "alpha"], tmp.env);

    expect(result.exitCode).toBe(0);
    expect(stdoutLines(result)).toEqual([dir]);
  });

  test("prints one substitutable line for the folder's own layer too", async () => {
    await writeSkillset(tmp, "omega", { instructions: "omega instructions\n" });
    await writeSkillset(tmp, "alpha", { instructions: "alpha instructions\n" });
    await runCli(["switch", "omega", "alpha", "--project", project.root], tmp.env);

    const result = await runCli(["edit", "--project", project.root], tmp.env);

    expect(result.exitCode).toBe(0);
    const printed = stdoutLines(result);
    expect(printed).toHaveLength(1);
    await expect(fs.readFile(path.join(printed[0] as string, "AGENTS.md"), "utf8")).resolves.toBe(
      "alpha instructions\n",
    );
  });

  test("reports the same directory under --json as it does in prose", async () => {
    const dir = await writeSkillset(tmp, "alpha");

    const result = await runCli(["edit", "alpha", "--json"], tmp.env);

    expect(result.exitCode).toBe(0);
    expect(soleJsonDocument(result).data).toMatchObject({
      name: "alpha",
      dir,
      fromStack: false,
    });
  });

  test("reports a name that is not in the cache as a run that failed", async () => {
    await writeSkillset(tmp, "alpha");

    const result = await runCli(["edit", "alpah", "--json"], tmp.env);

    expect(result.exitCode).toBe(1);
    const error = soleJsonDocument(result).error as Record<string, unknown>;
    expect(error.code).toBe("SKILLSET_NOT_FOUND");
    expect(error.suggestions).toContain("alpha");
  });

  test("reports a folder with no stack as a run that failed", async () => {
    const result = await runCli(["edit", "--project", project.root, "--json"], tmp.env);

    expect(result.exitCode).toBe(1);
    expect((soleJsonDocument(result).error as Record<string, unknown>).code).toBe("NO_STACK");
  });

  test("reports an unusable name as a usage error, naming what was wrong", async () => {
    const result = await runCli(["edit", "Alpha", "--json"], tmp.env);

    expect(result.exitCode).toBe(2);
    expect((soleJsonDocument(result).error as Record<string, unknown>).code).toBe("INVALID_NAME");
  });
});

describe("export", () => {
  let scratch: string;

  beforeEach(async () => {
    scratch = await fs.mkdtemp(path.join(os.tmpdir(), "nori-export-cli-"));
  });

  afterEach(async () => {
    await fs.rm(scratch, { recursive: true, force: true });
  });

  test("prints the plugin directory and nothing else, so it can be substituted", async () => {
    await writeSkillset(tmp, "alpha", { inlinedSkills: { greet: { "SKILL.md": "hello\n" } } });
    const dir = path.join(scratch, "out");

    const result = await runCli(["export", "alpha", dir], tmp.env);

    expect(result.exitCode).toBe(0);
    expect(stdoutLines(result)).toEqual([dir]);
    await expect(fs.readFile(path.join(dir, "skills/greet/SKILL.md"), "utf8")).resolves.toBe(
      "hello\n",
    );
  });

  test("keeps its notes off stdout, so the printed path stays usable", async () => {
    await writeSkillset(tmp, "alpha", { instructions: "always run the tests\n" });
    const dir = path.join(scratch, "out");

    const result = await runCli(["export", "alpha", dir], tmp.env);

    expect(stdoutLines(result)).toEqual([dir]);
    expect(result.stderr).toMatch(/instruction/i);
  });

  test("reports the same directory under --json as it does in prose", async () => {
    await writeSkillset(tmp, "alpha");
    const dir = path.join(scratch, "out");

    const result = await runCli(["export", "alpha", dir, "--json"], tmp.env);

    expect(result.exitCode).toBe(0);
    expect(soleJsonDocument(result).data).toMatchObject({ name: "alpha", dir });
  });

  test("carries what the conversion changed inside the JSON document", async () => {
    // Under --json stdout is the whole answer. A degradation reported only on stderr would be
    // invisible to the one caller that asked for machine-readable output.
    await writeSkillset(tmp, "alpha", { instructions: "always run the tests\n" });

    const result = await runCli(["export", "alpha", path.join(scratch, "out"), "--json"], tmp.env);

    const data = soleJsonDocument(result).data as { conversion: Array<{ code: string }> };
    expect(data.conversion.map((note) => note.code)).toContain("INSTRUCTIONS_BECAME_SKILL");
  });

  test("resolves a relative destination against the folder the command was run from", async () => {
    // Not `process.cwd()`, which in a real invocation is the same directory only by coincidence and
    // in a test is this checkout. Getting this wrong writes the plugin somewhere the user did not ask.
    await writeSkillset(tmp, "alpha");
    const from = await fs.mkdtemp(path.join(os.tmpdir(), "nori-export-from-"));

    const result = await runCli(["export", "alpha", "out"], tmp.env, from);

    expect(stdoutLines(result)).toEqual([path.join(from, "out")]);
    await expect(
      fs.readFile(path.join(from, "out", ".claude-plugin", "plugin.json"), "utf8"),
    ).resolves.toContain("alpha");
    await fs.rm(from, { recursive: true, force: true });
  });

  test("reports a name a plugin cannot carry as misuse, before it looks in the cache", async () => {
    // The name is what was typed and the rule is fixed, so the CLI could have rejected it up front —
    // which is what separates a 2 from a 1 everywhere else in this interface.
    const result = await runCli(
      ["export", "with.dot", path.join(scratch, "out"), "--json"],
      tmp.env,
    );

    expect(result.exitCode).toBe(2);
    expect((soleJsonDocument(result).error as Record<string, unknown>).code).toBe(
      "NAME_NOT_PORTABLE",
    );
  });

  test("reports a destination that already exists as a run that failed", async () => {
    await writeSkillset(tmp, "alpha");
    const dir = path.join(scratch, "out");
    await fs.mkdir(dir);

    const result = await runCli(["export", "alpha", dir, "--json"], tmp.env);

    expect(result.exitCode).toBe(1);
    expect((soleJsonDocument(result).error as Record<string, unknown>).code).toBe("ALREADY_EXISTS");
  });

  test("reports a name that is not in the cache as a run that failed", async () => {
    await writeSkillset(tmp, "alpha");

    const result = await runCli(["export", "alpah", path.join(scratch, "out"), "--json"], tmp.env);

    expect(result.exitCode).toBe(1);
    const error = soleJsonDocument(result).error as Record<string, unknown>;
    expect(error.code).toBe("SKILLSET_NOT_FOUND");
    expect(error.suggestions).toContain("alpha");
  });

  test("reports an unusable name as a usage error", async () => {
    const result = await runCli(["export", "Alpha", path.join(scratch, "out"), "--json"], tmp.env);

    expect(result.exitCode).toBe(2);
    expect((soleJsonDocument(result).error as Record<string, unknown>).code).toBe("INVALID_NAME");
  });
});

describe("completion", () => {
  test("puts the script on stdout and nothing else, so it can be eval'd", async () => {
    const result = await runCli(["completion", "bash"], tmp.env);

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("complete -F");
    // Anything else on stdout is evaluated too, which is how v1 offered its own error banner as
    // five completion candidates. The pointer still has to exist — on the other stream.
    expect(result.stdout).not.toContain("To learn more");
    expect(result.stderr).toContain("To learn more");
  });

  test("puts the install instruction where a caller capturing stdout will not eval it", async () => {
    const result = await runCli(["completion", "zsh"], tmp.env);

    expect(result.exitCode).toBe(0);
    expect(result.stderr).toContain("completion zsh");
    expect(result.stdout).not.toContain("completion zsh >");
  });

  test("ends the script with exactly one newline, so a redirected file is well formed", async () => {
    const result = await runCli(["completion", "bash"], tmp.env);

    expect(result.stdout).toContain("_nori_skillsets");
    expect(result.stdout.endsWith("\n")).toBe(true);
    expect(result.stdout.endsWith("\n\n")).toBe(false);
  });

  test("reports the same script under --json as it prints in prose", async () => {
    const prose = await runCli(["completion", "bash"], tmp.env);

    const json = await runCli(["completion", "bash", "--json"], tmp.env);

    expect(json.exitCode).toBe(0);
    const data = soleJsonDocument(json).data as Record<string, unknown>;
    expect(data.script as string).toContain("_nori_skillsets");
    expect(`${data.script as string}\n`).toBe(prose.stdout);
  });

  test("names every shell it can generate for, under --json", async () => {
    const result = await runCli(["completion", "zsh", "--json"], tmp.env);

    const data = soleJsonDocument(result).data as Record<string, unknown>;
    expect(data.shells).toEqual([...SHELLS]);
    expect(data.shell).toBe("zsh");
  });

  test("generates a script in the idiom of the shell that was asked for", async () => {
    const bash = await runCli(["completion", "bash"], tmp.env);
    const zsh = await runCli(["completion", "zsh"], tmp.env);

    expect(bash.stdout).toContain("complete -F");
    expect(bash.stdout).not.toContain("compdef");
    expect(zsh.stdout).toContain("compdef");
    expect(zsh.stdout).not.toContain("complete -F");
  });

  test("reports a shell it cannot generate for as a usage error", async () => {
    const result = await runCli(["completion", "fish", "--json"], tmp.env);

    expect(result.exitCode).toBe(2);
    const error = soleJsonDocument(result).error as Record<string, unknown>;
    expect(error.code).toBe("UNKNOWN_SHELL");
  });

  test("suggests the shell a near miss probably meant", async () => {
    const result = await runCli(["completion", "bahs", "--json"], tmp.env);

    expect(result.exitCode).toBe(2);
    expect((soleJsonDocument(result).error as Record<string, unknown>).suggestions).toContain(
      "bash",
    );
  });

  test("reports a missing shell name as a usage error", async () => {
    const result = await runCli(["completion"], tmp.env);

    expect(result.exitCode).toBe(2);
  });
});

describe("login", () => {
  test("stores credentials with --registrar and --token and exits 0", async () => {
    const result = await runCli(
      ["login", "--registrar", "https://r.example.com", "--token", "pat_abc", "--json"],
      tmp.env,
    );

    expect(result.exitCode).toBe(0);
    const payload = soleJsonDocument(result);
    expect(payload.ok).toBe(true);
  });

  test("reports the registrar and method in the success output", async () => {
    const result = await runCli(
      ["login", "--registrar", "https://r.example.com", "--token", "pat_abc", "--json"],
      tmp.env,
    );

    const payload = soleJsonDocument(result);
    const data = payload.data as Record<string, unknown>;
    expect(data.registrar).toBe("https://r.example.com");
    expect(data.method).toBe("token");
  });

  test("missing --registrar in non-interactive mode is a usage error", async () => {
    const result = await runCli(["-n", "login", "--json"], tmp.env);

    expect(result.exitCode).toBe(2);
    const payload = soleJsonDocument(result);
    expect(payload.ok).toBe(false);
    expect((payload.error as Record<string, unknown>).code).toBe("MISSING_REGISTRAR");
  });

  test("--registrar without --token or credentials in non-interactive mode is a usage error", async () => {
    const result = await runCli(
      ["-n", "login", "--registrar", "https://r.example.com", "--json"],
      tmp.env,
    );

    expect(result.exitCode).toBe(2);
  });

  test("--google with -n is refused", async () => {
    const result = await runCli(
      ["-n", "login", "--registrar", "https://r.example.com", "--google", "--json"],
      tmp.env,
    );

    expect(result.exitCode).toBe(1);
    const payload = soleJsonDocument(result);
    expect((payload.error as Record<string, unknown>).code).toBe("NON_INTERACTIVE_REFUSED");
  });
});

describe("logout", () => {
  test("exits 0 even when no credentials are stored", async () => {
    const result = await runCli(["logout", "--json"], tmp.env);

    expect(result.exitCode).toBe(0);
    const payload = soleJsonDocument(result);
    expect(payload.ok).toBe(true);
  });

  test("clears previously stored credentials", async () => {
    await runCli(
      ["login", "--registrar", "https://r.example.com", "--token", "pat_abc", "--json"],
      tmp.env,
    );

    const result = await runCli(["logout", "--json"], tmp.env);

    expect(result.exitCode).toBe(0);
    await expect(fs.access(credentialsPath(tmp.env))).rejects.toThrow();
  });
});

describe("new exit code for invalid names", () => {
  test("an invalid name exits with the usage-error code", async () => {
    const result = await runCli(["new", "!!!invalid!!!", "--json"], tmp.env);

    expect(result.exitCode).toBe(2);
    const payload = soleJsonDocument(result);
    expect((payload.error as Record<string, unknown>).code).toBe("INVALID_NAME");
  });
});

describe("download", () => {
  test("a missing argument is a usage error", async () => {
    const result = await runCli(["download"], tmp.env);

    expect(result.exitCode).toBe(2);
  });

  test("exits 1 when not logged in", async () => {
    const result = await runCli(["download", "my-skillset", "--json"], tmp.env);

    expect(result.exitCode).toBe(1);
    const payload = soleJsonDocument(result);
    expect((payload.error as Record<string, unknown>).code).toBe("NOT_LOGGED_IN");
  });

  test("exits 2 for an invalid name", async () => {
    await saveCredentials({ registrar: "https://r.example.com", token: "tok" }, tmp.env);

    const result = await runCli(["download", "INVALID", "--json"], tmp.env);

    expect(result.exitCode).toBe(2);
    const payload = soleJsonDocument(result);
    expect((payload.error as Record<string, unknown>).code).toBe("INVALID_NAME");
  });
});

describe("search", () => {
  test("a missing query argument is a usage error", async () => {
    const result = await runCli(["search"], tmp.env);

    expect(result.exitCode).toBe(2);
  });

  test("exits 1 when not logged in", async () => {
    const result = await runCli(["search", "my-query", "--json"], tmp.env);

    expect(result.exitCode).toBe(1);
    const payload = soleJsonDocument(result);
    expect((payload.error as Record<string, unknown>).code).toBe("NOT_LOGGED_IN");
  });

  test("exits 2 for an invalid --type", async () => {
    await saveCredentials({ registrar: "https://r.example.com", token: "tok" }, tmp.env);

    const result = await runCli(["search", "my-query", "--type", "widget", "--json"], tmp.env);

    expect(result.exitCode).toBe(2);
    const payload = soleJsonDocument(result);
    expect((payload.error as Record<string, unknown>).code).toBe("INVALID_TYPE");
  });

  test("reports suggestions for a near-miss --type under --json", async () => {
    await saveCredentials({ registrar: "https://r.example.com", token: "tok" }, tmp.env);

    const result = await runCli(["search", "my-query", "--type", "skilset", "--json"], tmp.env);

    expect(result.exitCode).toBe(2);
    const error = soleJsonDocument(result).error as Record<string, unknown>;
    expect(error.suggestions).toContain("skillset");
  });
});

describe("clone", () => {
  test("a missing argument is a usage error", async () => {
    const result = await runCli(["clone"], tmp.env);

    expect(result.exitCode).toBe(2);
  });

  test("exits 1 when no repo URL is configured", async () => {
    await saveCredentials({ registrar: "https://r.example.com", token: "tok" }, tmp.env);

    const result = await runCli(["clone", "my-skillset", "--json"], tmp.env);

    expect(result.exitCode).toBe(1);
    const payload = soleJsonDocument(result);
    expect((payload.error as Record<string, unknown>).code).toBe("NO_REPO");
  });

  test("exits 2 for an invalid name", async () => {
    await saveCredentials(
      { registrar: "https://r.example.com", token: "tok", repo: "https://github.com/org/repo" },
      tmp.env,
    );

    const result = await runCli(["clone", "INVALID", "--json"], tmp.env);

    expect(result.exitCode).toBe(2);
    const payload = soleJsonDocument(result);
    expect((payload.error as Record<string, unknown>).code).toBe("INVALID_NAME");
  });
});

describe("submit", () => {
  test("a missing argument is a usage error", async () => {
    const result = await runCli(["submit"], tmp.env);

    expect(result.exitCode).toBe(2);
  });

  test("exits 1 when not logged in", async () => {
    await writeSkillset(tmp, "my-skillset", { instructions: "hello\n" });

    const result = await runCli(["submit", "my-skillset", "--json"], tmp.env);

    expect(result.exitCode).toBe(1);
    const payload = soleJsonDocument(result);
    expect((payload.error as Record<string, unknown>).code).toBe("NOT_LOGGED_IN");
  });

  test("exits 2 for an invalid name", async () => {
    await saveCredentials(
      { registrar: "https://r.example.com", token: "tok", repo: "https://github.com/org/repo" },
      tmp.env,
    );

    const result = await runCli(["submit", "INVALID", "--json"], tmp.env);

    expect(result.exitCode).toBe(2);
    const payload = soleJsonDocument(result);
    expect((payload.error as Record<string, unknown>).code).toBe("INVALID_NAME");
  });
});

describe("publish", () => {
  test("a missing argument is a usage error", async () => {
    const result = await runCli(["publish"], tmp.env);

    expect(result.exitCode).toBe(2);
  });

  test("exits 1 when not logged in", async () => {
    const result = await runCli(["publish", "my-skillset", "--json"], tmp.env);

    expect(result.exitCode).toBe(1);
    const payload = soleJsonDocument(result);
    expect((payload.error as Record<string, unknown>).code).toBe("NOT_LOGGED_IN");
  });

  test("exits 2 for an invalid name", async () => {
    await saveCredentials(
      { registrar: "https://r.example.com", token: "tok", repo: "https://github.com/org/repo" },
      tmp.env,
    );

    const result = await runCli(["publish", "INVALID", "--json"], tmp.env);

    expect(result.exitCode).toBe(2);
    const payload = soleJsonDocument(result);
    expect((payload.error as Record<string, unknown>).code).toBe("INVALID_NAME");
  });
});

describe("promote", () => {
  test("a missing first argument is a usage error", async () => {
    const result = await runCli(["promote"], tmp.env);

    expect(result.exitCode).toBe(2);
  });

  test("a missing second argument is a usage error", async () => {
    const result = await runCli(["promote", "my-skillset"], tmp.env);

    expect(result.exitCode).toBe(2);
  });

  test("exits 1 when no repo URL is configured", async () => {
    await saveCredentials({ registrar: "https://r.example.com", token: "tok" }, tmp.env);
    await writeSkillset(tmp, "my-skillset", {
      instructions: "hello\n",
      inlinedSkills: { "my-skill": { "SKILL.md": "body\n" } },
    });

    const result = await runCli(["promote", "my-skillset", "my-skill", "--json"], tmp.env);

    expect(result.exitCode).toBe(1);
    const payload = soleJsonDocument(result);
    expect((payload.error as Record<string, unknown>).code).toBe("NO_REPO");
  });

  test("exits 2 for an invalid skillset name", async () => {
    await saveCredentials(
      { registrar: "https://r.example.com", token: "tok", repo: "https://github.com/org/repo" },
      tmp.env,
    );

    const result = await runCli(["promote", "INVALID", "my-skill", "--json"], tmp.env);

    expect(result.exitCode).toBe(2);
    const payload = soleJsonDocument(result);
    expect((payload.error as Record<string, unknown>).code).toBe("INVALID_NAME");
  });

  test("exits 2 for an invalid unit name", async () => {
    await saveCredentials(
      { registrar: "https://r.example.com", token: "tok", repo: "https://github.com/org/repo" },
      tmp.env,
    );

    const result = await runCli(["promote", "my-skillset", "INVALID", "--json"], tmp.env);

    expect(result.exitCode).toBe(2);
    const payload = soleJsonDocument(result);
    expect((payload.error as Record<string, unknown>).code).toBe("INVALID_NAME");
  });
});

describe("sync", () => {
  test("exits 1 when not logged in", async () => {
    const result = await runCli(["sync", "--json"], tmp.env);

    expect(result.exitCode).toBe(1);
    const payload = soleJsonDocument(result);
    expect((payload.error as Record<string, unknown>).code).toBe("NOT_LOGGED_IN");
  });

  test("succeeds with empty cache", async () => {
    await saveCredentials({ registrar: "https://r.example.com", token: "tok" }, tmp.env);

    const result = await runCli(["sync", "--json"], tmp.env);

    expect(result.exitCode).toBe(0);
    const payload = soleJsonDocument(result);
    expect(payload.ok).toBe(true);
  });
});

describe("login backward compatibility", () => {
  test("--registrar and --token still stores credentials (backward compat)", async () => {
    const result = await runCli(
      ["login", "--registrar", "https://r.example.com", "--token", "pat_abc", "--json"],
      tmp.env,
    );

    expect(result.exitCode).toBe(0);

    const creds = await loadCredentials(tmp.env);
    expect(creds.ok && creds.credentials).toMatchObject({
      registrar: "https://r.example.com",
      token: "pat_abc",
    });
  });
});
