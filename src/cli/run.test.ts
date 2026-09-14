import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { loadCredentials } from "../core/credentials.js";
import { configPath, credentialsPath } from "../core/paths.js";
import { runCli, stdoutLines, type CliResult } from "../testing/runCli.js";
import { writeSkillset as writeCachedSkillset } from "../testing/skillsets.js";
import { makeGitRepository, type GitRepository } from "../testing/gitRepository.js";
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
let repository: GitRepository | undefined;
const ensureRepository = async (): Promise<GitRepository> => {
  if (!repository) {
    repository = await makeGitRepository();
    expect(
      (await runCli(["config", "set", "repository", "--value", repository.root], tmp.env)).exitCode,
    ).toBe(0);
  }
  return repository;
};
const writeSkillset = async (
  _tmp: TmpHome,
  name: string,
  options: Parameters<typeof writeCachedSkillset>[2] = {},
): Promise<string> => {
  const repo = await ensureRepository();
  const dir = await writeCachedSkillset(
    { ...tmp, home: repo.root, env: { ...tmp.env, NORI_HOME: repo.root } },
    name,
    options,
  );
  const manifest = JSON.parse(await fs.readFile(path.join(dir, "nori.json"), "utf8")) as {
    version: string;
  };
  await repo.write(
    `skillsets/${name}/nori.lock`,
    JSON.stringify({
      lockfileVersion: 1,
      unit: `skillsets/${name}`,
      version: manifest.version,
      resolved: {},
    }),
  );
  await repo.commit();
  await repo.git("tag", `skillsets/${name}@${manifest.version}`);
  return dir;
};

beforeEach(async () => {
  tmp = await makeTmpHome();
  repository = undefined;
});

afterEach(async () => {
  await repository?.cleanup();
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

  test.each(["--project", "--agent", "--local", "--strict"])(
    "layer --help documents its %s parameter",
    async (flag) => {
      const result = await runCli(["layer", "--help"], tmp.env);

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
    const result = await runCli(["--non-interactive", "config", "list"], tmp.env);

    expect(result.exitCode).toBe(0);
  });

  test("-n is accepted as the short form of --non-interactive", async () => {
    const result = await runCli(["-n", "config", "list"], tmp.env);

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
    const result = await runCli(["layr"], tmp.env);

    expect(result.stderr).toMatch(/did you mean[^\n]*\blayer\b/i);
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
    const result = await runCli(["status", "--nonsense"], tmp.env);

    expect(result.exitCode).toBe(2);
  });

  test("an unknown flag shows the help for the subcommand it was given to", async () => {
    const result = await runCli(["status", "--nonsense"], tmp.env);

    expect(result.stderr).toContain("Usage: nori-skillsets status");
  });

  test("a near-miss flag explicitly suggests the flag that was meant", async () => {
    const result = await runCli(["status", "--jsonn"], tmp.env);

    expect(result.stderr).toMatch(/did you mean[^\n]*--json/i);
  });

  test("a missing required argument exits with the usage-error code", async () => {
    const result = await runCli(["config", "get"], tmp.env);

    expect(result.exitCode).toBe(2);
  });

  test("an unknown command reports a machine-readable code under --json", async () => {
    const result = await runCli(["frobnicate", "--json"], tmp.env);

    const payload = soleJsonDocument(result);
    expect(payload.ok).toBe(false);
    expect((payload.error as Record<string, unknown>).code).toBe("UNKNOWN_COMMAND");
  });

  test("a near-miss command offers structured suggestions under --json", async () => {
    const result = await runCli(["layr", "--json"], tmp.env);

    const error = soleJsonDocument(result).error as Record<string, unknown>;
    expect(error.suggestions).toContain("layer");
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
  test("an unwritable configuration directory is reported rather than crashing the process", async () => {
    await fs.chmod(tmp.home, 0o500);

    const result = await runCli(["config", "set", "agents", "--value", "codex"], tmp.env);

    await fs.chmod(tmp.home, 0o700);
    expect(result.exitCode).toBe(1);
    expect(result.stderr.length).toBeGreaterThan(0);
  });

  test("an unwritable configuration directory still yields a parseable error document under --json", async () => {
    await fs.chmod(tmp.home, 0o500);

    const result = await runCli(["config", "set", "agents", "--value", "codex", "--json"], tmp.env);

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
    await runCli(["config", "set", "agents", "--value", "codex"], tmp.env);

    const result = await runCli(["config", "get", "agents"], tmp.env);

    expect(stdoutLines(result)).toEqual(["codex"]);
    expect(result.stderr).toContain("learn more");
    expect(result.stdout).not.toContain("learn more");
  });

  test("the pointer appears exactly once per invocation", async () => {
    const result = await runCli(["config", "get", "agents"], tmp.env);

    expect(result.stderr.split("learn more")).toHaveLength(2);
  });

  test("a failing command prints the pointer too", async () => {
    const result = await runCli(["frobnicate"], tmp.env);

    expect(result.stderr).toContain("learn more");
  });

  test("the pointer is suppressed under --json so machine output stays clean", async () => {
    const result = await runCli(["config", "get", "agents", "--json"], tmp.env);

    expect(result.stderr).not.toContain("learn more");
  });
});

describe("config", () => {
  test("reports the default target before anyone has chosen one", async () => {
    const result = await runCli(["config", "list"], tmp.env);

    expect(result.exitCode).toBe(0);
    expect(stdoutLines(result)).toEqual(["agents=claude", "repository="]);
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

    expect(stdoutLines(result)).toEqual(["agents=codex,cursor", "repository="]);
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
    // specifically: it must offer configuration operations instead of root commands.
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

/** A project to compile into, plus a one-skill published skillset called `alpha` in the backing repository. */
const seedCompile = async (): Promise<TmpProject> => {
  await writeSkillset(tmp, "alpha", {
    instructions: "alpha instructions\n",
    inlinedSkills: { alpha: { "SKILL.md": "alpha skill\n" } },
  });
  return makeTmpProject();
};

describe("layer compilation", () => {
  let project: TmpProject;

  beforeEach(async () => {
    project = await seedCompile();
  });

  afterEach(async () => {
    await project.cleanup();
  });

  test("compiles into the folder named by --project", async () => {
    const result = await runCli(["layer", "alpha", "--project", project.root], tmp.env);

    expect(result.exitCode).toBe(0);
    await expect(
      fs.readFile(path.join(project.root, ".claude", "skills", "alpha", "SKILL.md"), "utf8"),
    ).resolves.toBe("alpha skill\n");
  });

  test("lists the paths it wrote, one per line, so the output can be piped", async () => {
    const result = await runCli(["layer", "alpha", "--project", project.root], tmp.env);

    expect(stdoutLines(result).sort()).toEqual([
      ".claude/skills/alpha/SKILL.md",
      ".claude/skills/nori-skillsets/SKILL.md",
      "CLAUDE.md",
    ]);
  });

  test("--json reports the stack and every outcome bucket in one document", async () => {
    const result = await runCli(["layer", "alpha", "--project", project.root, "--json"], tmp.env);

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
    await runCli(["layer", "alpha", "--project", project.root, "--agent", "codex"], tmp.env);

    await expect(
      fs.stat(path.join(project.root, ".agents", "skills", "alpha", "SKILL.md")),
    ).resolves.toBeDefined();
    await expect(
      fs.stat(path.join(project.root, ".claude", "skills", "alpha", "SKILL.md")),
    ).rejects.toThrow();
  });

  test("--strict fails the run rather than choosing between two layers", async () => {
    await writeSkillset(tmp, "beta", { inlinedSkills: { alpha: { "SKILL.md": "a rival\n" } } });

    await runCli(["layer", "alpha", "--project", project.root], tmp.env);
    const result = await runCli(
      ["layer", "beta", "--project", project.root, "--strict", "--json"],
      tmp.env,
    );

    expect(result.exitCode).toBe(1);
    expect((soleJsonDocument(result).error as Record<string, unknown>).code).toBe(
      "STRICT_CONFLICT",
    );
  });

  test("names a missing published skillset with actionable guidance", async () => {
    const result = await runCli(["layer", "alpah", "--project", project.root, "--json"], tmp.env);

    expect(result.exitCode).toBe(1);
    expect((soleJsonDocument(result).error as Record<string, unknown>).message).toContain("alpah");
  });

  test("reports a refused path without failing the run", async () => {
    // A refusal is the designed outcome of edit detection, not an error: exiting non-zero for an
    // expected outcome teaches a caller to write `|| true`, which then swallows the real failures.
    await runCli(["layer", "alpha", "--project", project.root], tmp.env);
    await fs.writeFile(
      path.join(project.root, ".claude", "skills", "alpha", "SKILL.md"),
      "I changed this\n",
      "utf8",
    );

    const result = await runCli(["layer", "alpha", "--project", project.root, "--json"], tmp.env);

    expect(result.exitCode).toBe(0);
    const data = soleJsonDocument(result).data as Record<string, unknown>;
    expect((data.refusals as Array<{ path: string }>).map((refusal) => refusal.path)).toEqual([
      ".claude/skills/alpha/SKILL.md",
    ]);
  });

  test("keeps a refusal on stderr, leaving stdout the list of paths it did write", async () => {
    await writeSkillset(tmp, "beta", { inlinedSkills: { beta: { "SKILL.md": "beta skill\n" } } });
    await runCli(["layer", "alpha", "--project", project.root], tmp.env);
    await fs.writeFile(
      path.join(project.root, ".claude", "skills", "alpha", "SKILL.md"),
      "I changed this\n",
      "utf8",
    );

    const result = await runCli(["layer", "beta", "--project", project.root], tmp.env);

    expect(result.stderr).toContain("refused");
    expect(stdoutLines(result)).toEqual([".claude/skills/beta/SKILL.md"]);
  });

  test("names itself nori-skillsets in the refusal line it prints", async () => {
    // A hand-written file where the skillset wants one is refused as unmanaged, and that refusal
    // line — the real terminal boundary — must name the tool. The temp project root is under
    // `nori-project-…`, never `nori-skillsets`, so only the renamed message can satisfy this.
    await fs.mkdir(path.join(project.root, ".claude", "skills", "alpha"), { recursive: true });
    await fs.writeFile(
      path.join(project.root, ".claude", "skills", "alpha", "SKILL.md"),
      "hand written\n",
      "utf8",
    );

    const result = await runCli(["layer", "alpha", "--project", project.root], tmp.env);

    const refused = result.stderr.split("\n").find((line) => line.startsWith("refused "));
    expect(refused).toContain("nori-skillsets");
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
    await runCli(["layer", "alpha", "--project", project.root], tmp.env);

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
    await runCli(["layer", "alpha", "--project", project.root], tmp.env);
    await runCli(["layer", "beta", "--project", project.root], tmp.env);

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
    await runCli(["layer", "alpha", "--project", project.root], tmp.env);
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
    await ensureRepository();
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
    expect(stdoutLines(result)).toEqual([path.join(repository!.root, "skillsets", "adopted")]);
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

describe("status path ownership", () => {
  let project: TmpProject;

  beforeEach(async () => {
    project = await seedCompile();
    await runCli(["layer", "alpha", "--project", project.root], tmp.env);
  });

  afterEach(async () => {
    await project.cleanup();
  });

  test("names the layer that owns a compiled file", async () => {
    const result = await runCli(
      ["status", "--path", ".claude/skills/alpha/SKILL.md", "--project", project.root],
      tmp.env,
    );

    expect(result.exitCode).toBe(0);
    expect(stdoutLines(result)).toEqual([
      "alpha@1.0.0\tfile\tunchanged\t.claude/skills/alpha/SKILL.md",
    ]);
  });

  test("succeeds with nothing on stdout for a path nori-skillsets did not write", async () => {
    await fs.writeFile(path.join(project.root, "README.md"), "mine\n", "utf8");

    const result = await runCli(
      ["status", "--path", "README.md", "--project", project.root],
      tmp.env,
    );

    expect(result.exitCode).toBe(0);
    expect(stdoutLines(result)).toEqual([]);
    expect(result.stderr).toContain("README.md");
  });

  test("--json says whether an unowned path is even there", async () => {
    const result = await runCli(
      ["status", "--path", "nowhere.md", "--project", project.root, "--json"],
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
    await runCli(["layer", "beta", "--project", project.root], tmp.env);

    const result = await runCli(
      ["status", "--path", "CLAUDE.md", "--project", project.root],
      tmp.env,
    );

    expect(stdoutLines(result)).toEqual([
      "alpha@1.0.0\tblock\tunchanged\tCLAUDE.md",
      "beta@1.0.0\tblock\tunchanged\tCLAUDE.md",
    ]);
  });

  test("is a usage error when no path is given", async () => {
    const result = await runCli(["status", "--project", project.root, "--path"], tmp.env);

    // Asserting the reason, not just the code: an `explain` that was never registered would also
    // exit 2, as an unknown command.
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain("argument missing");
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

describe("status, asked about the skill nori-skillsets compiles in itself", () => {
  let project: TmpProject;

  beforeEach(async () => {
    project = await seedCompile();
  });

  afterEach(async () => {
    await project.cleanup();
  });

  test("names nori as the owner, with no version, since it is bundled with the CLI", async () => {
    // The one owner that ever takes the no-version branch of the rendered line, and the path the
    // shipped skill most invites an agent to run `explain` on.
    await runCli(["layer", "alpha", "--project", project.root], tmp.env);

    const result = await runCli(
      ["status", "--path", ".claude/skills/nori-skillsets/SKILL.md", "--project", project.root],
      tmp.env,
    );

    expect(result.exitCode).toBe(0);
    expect(stdoutLines(result)).toEqual([
      "nori\tfile\tunchanged\t.claude/skills/nori-skillsets/SKILL.md",
    ]);
  });
});

describe("login", () => {
  const API_KEY = `nori_testorg_${"a".repeat(64)}`;

  test("stores credentials with --registrar and --token and exits 0", async () => {
    const result = await runCli(
      ["config", "login", "--registrar", "https://r.example.com", "--token", API_KEY, "--json"],
      tmp.env,
    );

    expect(result.exitCode).toBe(0);
    const payload = soleJsonDocument(result);
    expect(payload.ok).toBe(true);
  });

  test("reports the registrar and method in the success output", async () => {
    const result = await runCli(
      ["config", "login", "--registrar", "https://r.example.com", "--token", API_KEY, "--json"],
      tmp.env,
    );

    const payload = soleJsonDocument(result);
    const data = payload.data as Record<string, unknown>;
    expect(data.registrar).toBe("https://r.example.com");
    expect(data.method).toBe("token");
  });

  test("a --token that is not a nori_ API key is a usage error", async () => {
    const result = await runCli(
      ["config", "login", "--registrar", "https://r.example.com", "--token", "pat_abc", "--json"],
      tmp.env,
    );

    expect(result.exitCode).toBe(2);
    const payload = soleJsonDocument(result);
    expect(payload.ok).toBe(false);
    expect((payload.error as Record<string, unknown>).code).toBe("INVALID_API_TOKEN");
  });

  test("missing --registrar in non-interactive mode is a usage error", async () => {
    const result = await runCli(["-n", "config", "login", "--json"], tmp.env);

    expect(result.exitCode).toBe(2);
    const payload = soleJsonDocument(result);
    expect(payload.ok).toBe(false);
    expect((payload.error as Record<string, unknown>).code).toBe("MISSING_REGISTRAR");
  });

  test("--registrar without --token or credentials in non-interactive mode is a usage error", async () => {
    const result = await runCli(
      ["-n", "config", "login", "--registrar", "https://r.example.com", "--json"],
      tmp.env,
    );

    expect(result.exitCode).toBe(2);
  });

  test("--google with -n is refused", async () => {
    const result = await runCli(
      ["-n", "config", "login", "--registrar", "https://r.example.com", "--google", "--json"],
      tmp.env,
    );

    expect(result.exitCode).toBe(1);
    const payload = soleJsonDocument(result);
    expect((payload.error as Record<string, unknown>).code).toBe("NON_INTERACTIVE_REFUSED");
  });
});

describe("logout", () => {
  test("exits 0 even when no credentials are stored", async () => {
    const result = await runCli(["config", "logout", "--json"], tmp.env);

    expect(result.exitCode).toBe(0);
    const payload = soleJsonDocument(result);
    expect(payload.ok).toBe(true);
  });

  test("clears previously stored credentials", async () => {
    await runCli(
      [
        "config",
        "login",
        "--registrar",
        "https://r.example.com",
        "--token",
        `nori_testorg_${"a".repeat(64)}`,
        "--json",
      ],
      tmp.env,
    );

    const result = await runCli(["config", "logout", "--json"], tmp.env);

    expect(result.exitCode).toBe(0);
    await expect(fs.access(credentialsPath(tmp.env))).rejects.toThrow();
  });
});

describe("config login explicit token", () => {
  test("--registrar and --token stores the configured registrar credential", async () => {
    const apiKey = `nori_testorg_${"a".repeat(64)}`;
    const result = await runCli(
      ["config", "login", "--registrar", "https://r.example.com", "--token", apiKey, "--json"],
      tmp.env,
    );

    expect(result.exitCode).toBe(0);

    const creds = await loadCredentials(tmp.env);
    expect(creds.ok && creds.credentials).toMatchObject({
      registrar: "https://r.example.com",
      token: apiKey,
    });
  });
});
