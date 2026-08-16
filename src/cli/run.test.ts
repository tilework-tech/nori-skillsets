import fs from "node:fs/promises";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { runCli, stdoutLines, type CliResult } from "../testing/runCli.js";
import { makeTmpHome, permissionsApply, type TmpHome } from "../testing/tmpHome.js";

const VERBS = ["new", "list", "dir"];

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

  test("reports a rejected name as a runtime failure, not a usage error", async () => {
    const result = await runCli(["new", "My Skillset"], tmp.env);

    expect(result.exitCode).toBe(1);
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
