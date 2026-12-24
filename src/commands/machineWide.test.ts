import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { AGENT_NAMES, type AgentName } from "../core/agents.js";
import { makeGitRepository, releaseGitUnit, type GitRepository } from "../testing/gitRepository.js";
import { statusOf } from "./inspect.js";
import { addLayer, type StackResult } from "./stack.js";

/**
 * A home folder is where an agent reads its machine-wide configuration, so a stack compiled there
 * must land where each agent looks for its user-level files rather than where it looks inside a
 * repository.
 */

let platform: GitRepository;
let org: GitRepository;
let home: string;
let noriHome: string;
let env: NodeJS.ProcessEnv;

beforeEach(async () => {
  platform = await makeGitRepository();
  org = await makeGitRepository();
  home = await fs.mkdtemp(path.join(os.tmpdir(), "nori-machine-home-"));
  noriHome = await fs.mkdtemp(path.join(os.tmpdir(), "nori-machine-state-"));
  await fs.writeFile(
    path.join(noriHome, "config.json"),
    JSON.stringify({ repository: [`file://${platform.root}`] }),
  );
  env = { ...platform.env, HOME: home, NORI_HOME: noriHome };
});

afterEach(async () => {
  await platform.cleanup();
  await org.cleanup();
  await fs.rm(home, { recursive: true, force: true });
  await fs.rm(noriHome, { recursive: true, force: true });
});

const ok = (result: StackResult) => {
  if (!result.ok)
    throw new Error(`expected the stack to change, got ${result.code}: ${result.message}`);
  return result;
};

const read = (relative: string): Promise<string> => fs.readFile(path.join(home, relative), "utf8");

const exists = (relative: string): Promise<boolean> =>
  fs
    .access(path.join(home, relative))
    .then(() => true)
    .catch(() => false);

/** Every directory under the home folder holding a copy of the named skill. */
const copiesOf = async (skill: string): Promise<Array<string>> => {
  const found: Array<string> = [];
  const walk = async (dir: string): Promise<void> => {
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (!entry.isDirectory()) continue;
      if (entry.name === skill && (await fs.stat(path.join(full, "SKILL.md")).catch(() => null)))
        found.push(path.relative(home, full));
      else await walk(full);
    }
  };
  await walk(home);
  return found.sort();
};

const releaseSkillset = async (
  repo: GitRepository,
  name: string,
  skills: Record<string, string>,
  instructions = `${name} instructions\n`,
): Promise<void> => {
  for (const [skill, contents] of Object.entries(skills))
    await repo.write(`skillsets/${name}/skills/${skill}/SKILL.md`, contents);
  await releaseGitUnit(repo, `skillsets/${name}`, "1.0.0", { contents: instructions });
};

const ALL: ReadonlyArray<AgentName> = AGENT_NAMES;

describe("a stack compiled into the home folder", () => {
  test("puts each agent's instructions in its user-level instruction file", async () => {
    await releaseSkillset(platform, "platform", { alpha: "alpha skill\n" });

    ok(await addLayer({ root: home, name: "platform", agents: ALL }, env));

    for (const file of [
      ".claude/CLAUDE.md",
      ".codex/AGENTS.md",
      ".gemini/GEMINI.md",
      ".copilot/copilot-instructions.md",
      ".config/goose/AGENTS.md",
      ".config/opencode/AGENTS.md",
      ".cline/rules/AGENTS.md",
      ".factory/AGENTS.md",
      ".kimi-code/AGENTS.md",
      ".pi/agent/AGENTS.md",
    ]) {
      expect(await read(file), file).toContain("platform instructions");
    }
    expect(await exists("CLAUDE.md")).toBe(false);
    expect(await exists("AGENTS.md")).toBe(false);
    expect(await exists(".cursor/rules")).toBe(false);
  });

  test("gives Gemini and Antigravity one shared copy of the instructions agy reads", async () => {
    await releaseSkillset(platform, "platform", { alpha: "alpha skill\n" });

    ok(await addLayer({ root: home, name: "platform", agents: ["gemini", "antigravity"] }, env));

    const gemini = await read(".gemini/GEMINI.md");
    expect(gemini.split("platform instructions").length - 1).toBe(1);
    expect(await exists(".gemini/config/AGENTS.md")).toBe(false);
    expect(await copiesOf("alpha")).toEqual([
      ".agents/skills/alpha",
      ".gemini/config/skills/alpha",
    ]);
  });

  test("leaves a repository inside the home folder to repository locations", async () => {
    await releaseSkillset(platform, "platform", { alpha: "alpha skill\n" });
    const nested = path.join(home, "org", "workspace");
    await fs.mkdir(nested, { recursive: true });

    ok(await addLayer({ root: nested, name: "platform", agents: ["claude", "codex"] }, env));

    expect(await exists("org/workspace/CLAUDE.md")).toBe(true);
    expect(await exists("org/workspace/AGENTS.md")).toBe(true);
    expect(await exists(".claude/CLAUDE.md")).toBe(false);
  });

  test("gives Antigravity the repository locations it discovers in a repository inside the home folder", async () => {
    await releaseSkillset(platform, "platform", { alpha: "alpha skill\n" });
    const nested = path.join(home, "org", "workspace");
    await fs.mkdir(nested, { recursive: true });

    ok(await addLayer({ root: nested, name: "platform", agents: ["antigravity"] }, env));

    expect(await read("org/workspace/AGENTS.md")).toContain("platform instructions");
    expect(await copiesOf("alpha")).toEqual(["org/workspace/.agents/skills/alpha"]);
    expect(await exists(".gemini/GEMINI.md")).toBe(false);
    expect(await exists(".gemini/config")).toBe(false);
  });

  test("keeps one shared copy of each skill beside Claude's and Antigravity's own", async () => {
    await releaseSkillset(platform, "platform", { alpha: "alpha skill\n" });

    ok(await addLayer({ root: home, name: "platform", agents: ALL }, env));

    expect(await copiesOf("alpha")).toEqual([
      ".agents/skills/alpha",
      ".claude/skills/alpha",
      ".gemini/config/skills/alpha",
    ]);
  });

  test("moves a home folder compiled with repository locations to the user-level ones", async () => {
    await releaseSkillset(platform, "platform", { alpha: "alpha skill\n" });
    // Compiled while HOME pointed elsewhere, the way a CLI predating the home layout wrote it.
    ok(
      await addLayer(
        { root: home, name: "platform", agents: ["claude", "codex"] },
        { ...env, HOME: noriHome },
      ),
    );
    expect(await exists("CLAUDE.md")).toBe(true);

    ok(await addLayer({ root: home }, env));

    expect(await exists("CLAUDE.md")).toBe(false);
    expect(await exists("AGENTS.md")).toBe(false);
    expect(await read(".claude/CLAUDE.md")).toContain("platform instructions");
    expect(await read(".codex/AGENTS.md")).toContain("platform instructions");
  });
});

describe("a layer from another repository", () => {
  test("stacks on top of the project's own repository and wins on a shared skill name", async () => {
    await releaseSkillset(platform, "platform", { alpha: "platform alpha\n", gamma: "gamma\n" });
    await releaseSkillset(org, "sessions", { alpha: "org alpha\n", beta: "org beta\n" });
    ok(await addLayer({ root: home, name: "platform", agents: ["claude", "codex"] }, env));

    ok(await addLayer({ root: home, name: "sessions", repository: `file://${org.root}` }, env));

    expect(await read(".agents/skills/alpha/SKILL.md")).toBe("org alpha\n");
    expect(await read(".claude/skills/beta/SKILL.md")).toBe("org beta\n");
    expect(await read(".claude/skills/gamma/SKILL.md")).toBe("gamma\n");
    const instructions = await read(".codex/AGENTS.md");
    expect(instructions).toContain("platform instructions");
    expect(instructions).toContain("sessions instructions");
    expect(instructions.indexOf("platform instructions")).toBeLessThan(
      instructions.indexOf("sessions instructions"),
    );
  });

  test("is read from that repository again when the stack is refreshed", async () => {
    await releaseSkillset(platform, "platform", { gamma: "gamma\n" });
    await releaseSkillset(org, "sessions", { beta: "org beta\n" });
    ok(await addLayer({ root: home, name: "platform", agents: ["claude"] }, env));
    ok(await addLayer({ root: home, name: "sessions", repository: `file://${org.root}` }, env));
    await org.write("skillsets/sessions/skills/beta/SKILL.md", "org beta two\n");
    await releaseGitUnit(org, "skillsets/sessions", "1.1.0", { contents: "sessions two\n" });

    ok(await addLayer({ root: home }, env));

    expect(await read(".claude/skills/beta/SKILL.md")).toBe("org beta two\n");
    expect(await read(".claude/CLAUDE.md")).toContain("sessions two");
  });

  test("is reported with its repository by status", async () => {
    await releaseSkillset(platform, "platform", {});
    await releaseSkillset(org, "sessions", {});
    ok(await addLayer({ root: home, name: "platform", agents: ["claude"] }, env));
    ok(await addLayer({ root: home, name: "sessions", repository: `file://${org.root}` }, env));

    const status = await statusOf({ root: home });

    if (!status.ok) throw new Error(status.message);
    expect(status.repository).toBe(`file://${platform.root}`);
    expect(status.layers.map((layer) => [layer.name, layer.repository])).toEqual([
      ["platform", undefined],
      ["sessions", `file://${org.root}`],
    ]);
  });
});
