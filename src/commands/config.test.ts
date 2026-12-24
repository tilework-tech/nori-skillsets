import fs from "node:fs/promises";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import {
  configAdd,
  configGet,
  configInteractive,
  configList,
  configRemove,
  configSet,
  configUnset,
  type ConfigEntry,
  type ConfigReadResult,
  type ConfigWriteResult,
} from "./config.js";
import { AGENT_NAMES } from "../core/agents.js";
import { configPath } from "../core/paths.js";
import { makeTmpHome, seedConfigFile, type TmpHome } from "../testing/tmpHome.js";

let tmp: TmpHome;

beforeEach(async () => {
  tmp = await makeTmpHome();
});

afterEach(async () => {
  await tmp.cleanup();
});

const entryOf = (result: ConfigReadResult | ConfigWriteResult): ConfigEntry => {
  if (!result.ok) {
    throw new Error(`expected success, but the command failed: ${result.message}`);
  }
  return result.entry;
};

const agentsValue = async (): Promise<Array<string>> =>
  entryOf(await configGet("agents", tmp.env)).value;

const configFileExists = async (): Promise<boolean> =>
  fs
    .stat(configPath(tmp.env))
    .then(() => true)
    .catch(() => false);

describe("reading a key nobody has set", () => {
  test("answers with a usable default instead of nothing", async () => {
    expect(await agentsValue()).toEqual(["claude"]);
  });

  test("says the answer is a default rather than a choice the user made", async () => {
    expect(entryOf(await configGet("agents", tmp.env)).isSet).toBe(false);
  });
});

describe("reading a key that was set", () => {
  test("answers with what was written", async () => {
    await configSet({ key: "agents", values: ["codex"] }, tmp.env);

    expect(await agentsValue()).toEqual(["codex"]);
  });

  test("distinguishes a chosen value from a defaulted one", async () => {
    await configSet({ key: "agents", values: ["claude"] }, tmp.env);

    const entry = entryOf(await configGet("agents", tmp.env));

    // Deliberately the same value as the default: only `isSet` can tell the two states apart.
    expect(entry.value).toEqual(["claude"]);
    expect(entry.isSet).toBe(true);
  });
});

describe("a key that does not exist", () => {
  test("is refused rather than quietly read as unset", async () => {
    const result = await configGet("agent", tmp.env);

    expect(result.ok).toBe(false);
    expect(!result.ok && result.code).toBe("UNKNOWN_KEY");
    expect(!result.ok && result.usage).toBe(true);
  });

  test("is refused on write too, so a typo cannot reach the file", async () => {
    const result = await configSet({ key: "agent", values: ["codex"] }, tmp.env);

    expect(result.ok).toBe(false);
    expect(await configFileExists()).toBe(false);
  });

  test("enumerates the keys that do exist", async () => {
    const result = await configGet("agent", tmp.env);

    expect(!result.ok && result.message).toContain("agents");
  });

  test("suggests the key that was probably meant, and only that one", async () => {
    const result = await configGet("agentz", tmp.env);

    expect(!result.ok && result.suggestions).toEqual(["agents"]);
  });
});

describe("a value the tool does not recognise", () => {
  test("is refused", async () => {
    const result = await configSet({ key: "agents", values: ["emacs"] }, tmp.env);

    expect(result.ok).toBe(false);
    expect(!result.ok && result.code).toBe("INVALID_VALUE");
    expect(!result.ok && result.usage).toBe(true);
  });

  test("leaves the file unwritten, rather than persisting a value it just rejected", async () => {
    await configSet({ key: "agents", values: ["codex", "emacs"] }, tmp.env);

    expect(await configFileExists()).toBe(false);
  });

  test("does not disturb a value that was already set", async () => {
    await configSet({ key: "agents", values: ["codex"] }, tmp.env);

    await configSet({ key: "agents", values: ["emacs"] }, tmp.env);

    expect(await agentsValue()).toEqual(["codex"]);
  });

  test("enumerates every value that would have been accepted", async () => {
    const result = await configSet({ key: "agents", values: ["emacs"] }, tmp.env);

    for (const agent of AGENT_NAMES) {
      expect(!result.ok && result.message).toContain(agent);
    }
  });

  test("suggests the value that was probably meant, and only that one", async () => {
    const result = await configSet({ key: "agents", values: ["claud"] }, tmp.env);

    expect(!result.ok && result.suggestions).toEqual(["claude"]);
  });

  test("is refused when added one at a time, not only when set wholesale", async () => {
    expect((await configAdd({ key: "agents", value: "emacs" }, tmp.env)).ok).toBe(false);
  });
});

describe("setting", () => {
  test("replaces the whole list rather than appending to it", async () => {
    await configSet({ key: "agents", values: ["codex", "cursor"] }, tmp.env);

    await configSet({ key: "agents", values: ["claude"] }, tmp.env);

    expect(await agentsValue()).toEqual(["claude"]);
  });

  test("keeps the order the values were given in", async () => {
    await configSet({ key: "agents", values: ["cursor", "claude", "codex"] }, tmp.env);

    expect(await agentsValue()).toEqual(["cursor", "claude", "codex"]);
  });

  test("collapses a repeated value instead of storing it twice", async () => {
    await configSet({ key: "agents", values: ["codex", "claude", "codex"] }, tmp.env);

    expect(await agentsValue()).toEqual(["codex", "claude"]);
  });

  test("refuses an empty set, which would otherwise look like a way to clear the key", async () => {
    expect((await configSet({ key: "agents", values: [] }, tmp.env)).ok).toBe(false);
  });

  test("points at the command that actually clears a key", async () => {
    const result = await configSet({ key: "agents", values: [] }, tmp.env);

    expect(!result.ok && result.message).toContain("unset");
  });
});

describe("adding", () => {
  test("appends to what is already there", async () => {
    await configSet({ key: "agents", values: ["claude"] }, tmp.env);

    await configAdd({ key: "agents", value: "codex" }, tmp.env);

    expect(await agentsValue()).toEqual(["claude", "codex"]);
  });

  test("starts from the default when nothing was set", async () => {
    await configAdd({ key: "agents", value: "codex" }, tmp.env);

    expect(await agentsValue()).toEqual(["claude", "codex"]);
  });

  test("can be re-run safely, reporting that nothing changed", async () => {
    await configAdd({ key: "agents", value: "codex" }, tmp.env);

    const result = await configAdd({ key: "agents", value: "codex" }, tmp.env);

    expect(result.ok).toBe(true);
    expect(result.ok && result.changed).toBe(false);
    expect(await agentsValue()).toEqual(["claude", "codex"]);
  });

  test("adding what the default already supplies leaves the key unset", async () => {
    const result = await configAdd({ key: "agents", value: "claude" }, tmp.env);

    expect(result.ok && result.changed).toBe(false);
    expect(await configFileExists()).toBe(false);
  });
});

describe("removing", () => {
  test("takes the value out of the list", async () => {
    await configSet({ key: "agents", values: ["claude", "codex"] }, tmp.env);

    await configRemove({ key: "agents", value: "claude" }, tmp.env);

    expect(await agentsValue()).toEqual(["codex"]);
  });

  test("can be re-run safely, reporting that nothing changed", async () => {
    await configSet({ key: "agents", values: ["claude"] }, tmp.env);

    const result = await configRemove({ key: "agents", value: "cursor" }, tmp.env);

    expect(result.ok).toBe(true);
    expect(result.ok && result.changed).toBe(false);
  });

  test("does not turn a key nobody has set into a choice they never made", async () => {
    // Removing a value the default does not contain must not quietly pin the default in place:
    // `isSet` is how the tool records that a user chose a target, and nobody chose anything here.
    const result = await configRemove({ key: "agents", value: "codex" }, tmp.env);

    expect(result.ok && result.changed).toBe(false);
    expect(await configFileExists()).toBe(false);
    expect(entryOf(await configGet("agents", tmp.env)).isSet).toBe(false);
  });

  test("still records a choice when the removed value was one the default supplied", async () => {
    const result = await configRemove({ key: "agents", value: "claude" }, tmp.env);

    expect(result.ok && result.changed).toBe(true);
    const entry = entryOf(await configGet("agents", tmp.env));
    expect(entry.value).toEqual([]);
    expect(entry.isSet).toBe(true);
  });

  test("leaves an empty but deliberate list when the last value goes", async () => {
    await configSet({ key: "agents", values: ["claude"] }, tmp.env);

    await configRemove({ key: "agents", value: "claude" }, tmp.env);

    // Compiling for nothing is a choice the user is allowed to make. Falling back to the default
    // here would silently re-add the agent they just removed.
    const entry = entryOf(await configGet("agents", tmp.env));
    expect(entry.value).toEqual([]);
    expect(entry.isSet).toBe(true);
  });
});

describe("unsetting", () => {
  test("returns the key to its default", async () => {
    await configSet({ key: "agents", values: ["codex"] }, tmp.env);

    await configUnset("agents", tmp.env);

    const entry = entryOf(await configGet("agents", tmp.env));
    expect(entry.value).toEqual(["claude"]);
    expect(entry.isSet).toBe(false);
  });

  test("succeeds on a key that was never set", async () => {
    const result = await configUnset("agents", tmp.env);

    expect(result.ok).toBe(true);
    expect(result.ok && result.changed).toBe(false);
  });
});

describe("listing", () => {
  test("reports every key, including the ones nobody has set", async () => {
    const result = await configList(tmp.env);

    expect(result.ok && result.entries.map((entry) => entry.key)).toEqual(["agents", "repository"]);
  });

  test("marks an unset key as unset here too, not only when read on its own", async () => {
    const result = await configList(tmp.env);

    expect(result.ok && result.entries[0]?.isSet).toBe(false);
  });
});

describe("a file written by a version that knows more than this one", () => {
  test("still answers, rather than refusing over a value it cannot place", async () => {
    await seedConfigFile(tmp, JSON.stringify({ agents: ["claude", "not-a-real-agent"] }));

    expect(await agentsValue()).toEqual(["claude", "not-a-real-agent"]);
  });

  test("says out loud which value it did not recognise", async () => {
    await seedConfigFile(tmp, JSON.stringify({ agents: ["claude", "not-a-real-agent"] }));

    const result = await configGet("agents", tmp.env);

    expect(result.ok && result.problems.join(" ")).toContain("not-a-real-agent");
  });

  test.each([
    ["adding", async () => configAdd({ key: "agents", value: "cursor" }, tmp.env)],
    ["removing", async () => configRemove({ key: "agents", value: "codex" }, tmp.env)],
    ["unsetting", async () => configUnset("agents", tmp.env)],
    ["setting", async () => configSet({ key: "agents", values: ["cursor"] }, tmp.env)],
  ])("keeps its unknown keys when this version is %s a key it does know", async (_label, act) => {
    // Seeded with `codex` present so every row genuinely rewrites the file. A row that turns out
    // to be a no-op would preserve `futureKey` by never touching it, and prove nothing.
    const file = await seedConfigFile(
      tmp,
      JSON.stringify({ agents: ["claude", "codex"], futureKey: 1 }),
    );

    await act();

    expect(JSON.parse(await fs.readFile(file, "utf8")).futureKey).toBe(1);
  });

  test("keeps an unrecognised value it was not asked to touch", async () => {
    const file = await seedConfigFile(tmp, JSON.stringify({ agents: ["not-a-real-agent"] }));

    await configAdd({ key: "agents", value: "codex" }, tmp.env);

    expect(JSON.parse(await fs.readFile(file, "utf8")).agents).toEqual([
      "not-a-real-agent",
      "codex",
    ]);
  });
});

describe("a config file that cannot be understood", () => {
  const BROKEN = "{ not json";

  test("stops a read rather than answering with a default that is not in force", async () => {
    await seedConfigFile(tmp, BROKEN);

    const result = await configGet("agents", tmp.env);

    expect(result.ok).toBe(false);
    // Not a usage error: the input was fine, the stored state is not, and only the exit code the
    // `usage` flag drives tells a caller whether to fix its arguments or the file.
    expect(!result.ok && result.usage).toBe(false);
  });

  test("stops a listing too", async () => {
    await seedConfigFile(tmp, BROKEN);

    expect((await configList(tmp.env)).ok).toBe(false);
  });

  test("stops a write and leaves the file alone", async () => {
    const file = await seedConfigFile(tmp, BROKEN);

    const result = await configSet({ key: "agents", values: ["codex"] }, tmp.env);

    expect(result.ok).toBe(false);
    expect(await fs.readFile(file, "utf8")).toBe(BROKEN);
  });

  test("names the file, because the only way forward is to go and edit it", async () => {
    const file = await seedConfigFile(tmp, BROKEN);

    const result = await configGet("agents", tmp.env);

    expect(!result.ok && result.message).toContain(file);
  });
});

describe("configInteractive", () => {
  test("saves the selected agents to the config file", async () => {
    const result = await configInteractive(tmp.env, {
      selectAgents: async () => ["claude", "cursor"],
    });

    expect(result).toMatchObject({ ok: true, changed: true });
    expect(await agentsValue()).toEqual(["claude", "cursor"]);
  });

  test("returns CANCELLED when the user cancels the prompt", async () => {
    const result = await configInteractive(tmp.env, {
      selectAgents: async () => null,
    });

    expect(result).toMatchObject({ ok: false, code: "CANCELLED" });
  });

  test("does not write when the selection matches the current config", async () => {
    await configSet({ key: "agents", values: ["codex"] }, tmp.env);

    const result = await configInteractive(tmp.env, {
      selectAgents: async () => ["codex"],
    });

    expect(result).toMatchObject({ ok: true, changed: false });
  });

  test("does not write when the selection matches the default agents", async () => {
    const result = await configInteractive(tmp.env, {
      selectAgents: async () => ["claude"],
    });

    expect(result).toMatchObject({ ok: true, changed: false });
  });

  test("rejects an empty selection from the prompter", async () => {
    const result = await configInteractive(tmp.env, {
      selectAgents: async () => [],
    });

    expect(result).toMatchObject({ ok: false, code: "MISSING_VALUE" });
  });

  test("propagates config load failures without calling the prompter", async () => {
    await seedConfigFile(tmp, "not json at all");
    let prompterCalled = false;

    const result = await configInteractive(tmp.env, {
      selectAgents: async () => {
        prompterCalled = true;
        return ["claude"];
      },
    });

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe("CONFIG_UNPARSEABLE");
    expect(prompterCalled).toBe(false);
  });
});

describe("the repository setting", () => {
  test("stores a Git URL as given, so no clone is needed", async () => {
    const url = "https://registrar.example/git/repository.git";
    await configSet({ key: "repository", values: [url] }, tmp.env);
    expect(entryOf(await configGet("repository", tmp.env)).value).toEqual([url]);
  });

  test("stores a checkout path as an absolute path", async () => {
    await configSet({ key: "repository", values: ["relative/checkout"] }, tmp.env);
    expect(entryOf(await configGet("repository", tmp.env)).value).toEqual([
      path.resolve("relative/checkout"),
    ]);
  });
});
