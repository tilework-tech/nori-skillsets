import fs from "node:fs/promises";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { loadConfig, saveConfig } from "./config.js";
import { makeTmpHome, seedConfigFile, type TmpHome } from "../testing/tmpHome.js";

let tmp: TmpHome;

beforeEach(async () => {
  tmp = await makeTmpHome();
});

afterEach(async () => {
  await tmp.cleanup();
});

const loadedConfig = async (): Promise<Record<string, unknown>> => {
  const load = await loadConfig(tmp.env);
  if (!load.ok) {
    throw new Error(`expected the config to load, but it failed: ${load.message}`);
  }
  return load.config;
};

describe("a config that has never been written", () => {
  test("loads as genuinely empty rather than as a guess", async () => {
    const load = await loadConfig(tmp.env);

    expect(load.ok && load.config).toEqual({});
  });

  test("reports no problems, because a first run is not a fault", async () => {
    const load = await loadConfig(tmp.env);

    expect(load.ok && load.problems).toEqual([]);
  });
});

describe("round trip", () => {
  test("reads back what was written", async () => {
    await saveConfig({ agents: ["codex", "cursor"] }, tmp.env);

    expect((await loadedConfig()).agents).toEqual(["codex", "cursor"]);
  });

  test("creates the nori-skillsets home when it does not exist yet", async () => {
    await fs.rm(tmp.home, { recursive: true, force: true });

    await saveConfig({ agents: ["claude"] }, tmp.env);

    expect((await loadedConfig()).agents).toEqual(["claude"]);
  });
});

describe("keys this version does not know about", () => {
  test("survive a write performed by this version", async () => {
    // A newer client may have written keys this build has never heard of. Read-modify-write must
    // not be how they disappear.
    const file = await seedConfigFile(
      tmp,
      JSON.stringify({ agents: ["claude"], futureKey: { nested: 1 } }),
    );

    const config = await loadedConfig();
    await saveConfig({ ...config, agents: ["codex"] }, tmp.env);

    const onDisk = JSON.parse(await fs.readFile(file, "utf8"));
    expect(onDisk.futureKey).toEqual({ nested: 1 });
    expect(onDisk.agents).toEqual(["codex"]);
  });
});

describe("a config file that cannot be understood", () => {
  // The code is not incidental: it is surfaced verbatim as the CLI's machine-readable error code,
  // so it is the thing a caller branches on to tell "go fix the file" from anything else.
  test.each([
    ["it is not JSON", "{ not json", "CONFIG_UNPARSEABLE"],
    ["it is empty", "", "CONFIG_UNPARSEABLE"],
    ["it holds only whitespace", "  \n ", "CONFIG_UNPARSEABLE"],
    [
      "a known key holds the wrong kind of value",
      JSON.stringify({ agents: "claude" }),
      "CONFIG_INVALID",
    ],
    ["it is a list rather than a set of settings", JSON.stringify(["claude"]), "CONFIG_INVALID"],
    ["it is a bare literal", "null", "CONFIG_INVALID"],
  ])("fails to load when %s", async (_label, contents, code) => {
    await seedConfigFile(tmp, contents);

    const load = await loadConfig(tmp.env);

    expect(load.ok).toBe(false);
    expect(!load.ok && load.code).toBe(code);
  });

  test("names the file, so there is something to go and fix", async () => {
    const file = await seedConfigFile(tmp, "{ not json");

    const load = await loadConfig(tmp.env);

    expect(!load.ok && load.message).toContain(file);
  });

  test.each([
    ["unparseable", "{ not json"],
    ["empty", ""],
    ["structurally wrong", JSON.stringify({ agents: "claude" })],
  ])(
    "is left byte-for-byte intact when a write is attempted and it is %s",
    async (_label, contents) => {
      const file = await seedConfigFile(tmp, contents);

      // Named path, not a bare throw: an incidental failure from somewhere else in the write
      // would otherwise satisfy this and the file check would still pass.
      await expect(saveConfig({ agents: ["codex"] }, tmp.env)).rejects.toThrow(file);

      expect(await fs.readFile(file, "utf8")).toBe(contents);
    },
  );
});

describe("writes racing each other", () => {
  test("leave one writer's complete document rather than a mixture of both", async () => {
    // There is no lock, so an update can be lost. What must not happen is a file carrying part of
    // one write and part of another, which would take the whole configuration with it.
    const agents = ["claude", "codex", "cursor"];

    await Promise.all(agents.map((agent) => saveConfig({ agents: [agent] }, tmp.env)));

    expect(agents).toContain(((await loadedConfig()).agents as Array<string>)[0]);
  });
});
