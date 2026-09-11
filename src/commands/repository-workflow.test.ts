import fs from "node:fs/promises";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { makeGitRepository, releaseGitUnit, type GitRepository } from "../testing/gitRepository.js";
import { projectSnapshot, writeProjectFiles } from "../testing/projects.js";
import { runCli } from "../testing/runCli.js";
import { writeSkillset } from "../testing/skillsets.js";
import { makeTmpHome, makeTmpProject, type TmpHome, type TmpProject } from "../testing/tmpHome.js";

let repo: GitRepository;
let project: TmpProject;
let home: TmpHome;
const cleanups: Array<() => Promise<void>> = [];
beforeEach(async () => {
  repo = await makeGitRepository();
  project = await makeTmpProject();
  home = await makeTmpHome();
  cleanups.push(repo.cleanup, project.cleanup, home.cleanup);
});
afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((cleanup) => cleanup()));
});
const invoke = (args: string[]) =>
  runCli([...args, "--json"], { ...repo.env, ...home.env }, project.root);
const succeed = async (args: string[]) => {
  const result = await invoke(args);
  expect(result.exitCode, result.stdout + result.stderr).toBe(0);
  return JSON.parse(result.stdout).data;
};
const select = () => succeed(["config", "set", "repository", "--value", repo.root]);
const read = (relative: string) => fs.readFile(path.join(project.root, relative), "utf8");
const publish = (name: string, version = "1.0.0") =>
  releaseGitUnit(repo, `skillsets/${name}`, version);

describe("repository-backed project workflows", () => {
  test("refreshes every selected layer in order without duplicating or moving a named layer", async () => {
    await publish("alpha");
    await publish("beta");
    await select();
    await succeed(["layer", "alpha"]);
    await succeed(["layer", "beta"]);
    await publish("alpha", "2.0.0");
    await publish("beta", "2.0.0");
    await succeed(["layer"]);
    await succeed(["layer", "alpha"]);
    const status = await succeed(["status"]);
    expect(
      status.layers.map((layer: { name: string; version: string }) => [layer.name, layer.version]),
    ).toEqual([
      ["alpha", "2.0.0"],
      ["beta", "2.0.0"],
    ]);
    const instructions = await read("CLAUDE.md");
    expect(instructions.indexOf("skillsets/alpha 2.0.0")).toBeLessThan(
      instructions.indexOf("skillsets/beta 2.0.0"),
    );
  });

  test("fetches published updates without changing the editable checkout", async () => {
    await publish("alpha");
    const checkout = path.join(home.home, "checkout");
    await repo.git("clone", repo.root, checkout);
    await succeed(["config", "set", "repository", "--value", checkout]);
    await succeed(["layer", "alpha"]);
    await fs.writeFile(path.join(checkout, "skillsets/alpha/AGENTS.md"), "uncommitted preview\n");
    const before = await repo.git("-C", checkout, "rev-parse", "HEAD");
    await publish("alpha", "2.0.0");
    await succeed(["layer"]);
    expect(await read("CLAUDE.md")).toContain("skillsets/alpha 2.0.0");
    expect(await repo.git("-C", checkout, "rev-parse", "HEAD")).toBe(before);
    expect(await fs.readFile(path.join(checkout, "skillsets/alpha/AGENTS.md"), "utf8")).toBe(
      "uncommitted preview\n",
    );
  });

  test("local preview is temporary and records the actual source mode", async () => {
    await publish("alpha");
    await select();
    await repo.write("skillsets/alpha/AGENTS.md", "local preview\n");
    await succeed(["layer", "alpha", "--local"]);
    expect(await read("CLAUDE.md")).toContain("local preview");
    expect((await succeed(["status"])).layers[0].mode).toBe("local");
    await succeed(["layer"]);
    expect(await read("CLAUDE.md")).toContain("skillsets/alpha 1.0.0");
    expect((await succeed(["status"])).layers[0].mode).toBe("published");
  });

  test("unlayer keeps saved local inputs when the checkout disappears", async () => {
    await publish("alpha");
    await publish("beta");
    await select();
    await succeed(["layer", "alpha", "--local"]);
    await succeed(["layer", "beta", "--local"]);
    await repo.write("skillsets/beta/AGENTS.md", "later edit must not appear\n");
    await fs.rename(repo.root, `${repo.root}-moved`);
    cleanups.push(() => fs.rm(`${repo.root}-moved`, { recursive: true, force: true }));
    await succeed(["unlayer", "alpha"]);
    expect(await read("CLAUDE.md")).toContain("skillsets/beta 1.0.0");
    expect(await read("CLAUDE.md")).not.toContain("later edit");
    expect((await succeed(["status"])).layers.map((layer: { name: string }) => layer.name)).toEqual(
      ["beta"],
    );
  });

  test("removing an absent selection does not rewrite state or require a source", async () => {
    await publish("alpha");
    await select();
    await succeed(["layer", "alpha"]);
    await fs.rm(repo.root, { recursive: true, force: true });
    const before = await projectSnapshot(project.root);
    await succeed(["unlayer", "absent"]);
    expect(await projectSnapshot(project.root)).toEqual(before);
  });

  test("unlayer all preserves user prose, edited files and unrelated content offline", async () => {
    await publish("alpha");
    await repo.write("skillsets/alpha/inlined-skills/check/SKILL.md", "owned\n");
    await select();
    await writeProjectFiles(project.root, {
      "CLAUDE.md": "My prose\n",
      ".claude/skills/mine/SKILL.md": "mine\n",
    });
    await succeed(["layer", "alpha", "--local"]);
    await writeProjectFiles(project.root, { ".claude/skills/check/SKILL.md": "my edit\n" });
    await fs.rm(repo.root, { recursive: true, force: true });
    await succeed(["unlayer", "--all"]);
    expect(await read("CLAUDE.md")).toBe("My prose\n");
    expect(await read(".claude/skills/check/SKILL.md")).toBe("my edit\n");
    expect(await read(".claude/skills/mine/SKILL.md")).toBe("mine\n");
    expect((await succeed(["status"])).layers).toEqual([]);
  });

  test("unreadable ownership state is preserved and blocks removal", async () => {
    await writeProjectFiles(project.root, {
      ".nori/manifest.json": "{broken",
      "CLAUDE.md": "user text\n",
    });
    const before = await projectSnapshot(project.root);
    const result = await invoke(["unlayer", "--all"]);
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toMatch(/manifest|ownership/i);
    expect(await projectSnapshot(project.root)).toEqual(before);
  });

  test("failed refresh preserves output and recorded selections", async () => {
    await publish("alpha");
    await select();
    await succeed(["layer", "alpha"]);
    await publish("alpha", "2.0.0");
    await repo.write("skillsets/alpha/nori.lock", "{broken");
    await repo.commit();
    await repo.git("tag", "-f", "skillsets/alpha@2.0.0");
    const before = await projectSnapshot(project.root);
    const result = await invoke(["layer"]);
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toMatch(/lock/i);
    expect(await projectSnapshot(project.root)).toEqual(before);
  });

  test("a project keeps its repository when the global default changes", async () => {
    await publish("alpha");
    await select();
    await succeed(["layer", "alpha"]);
    const other = await makeGitRepository();
    cleanups.push(other.cleanup);
    await releaseGitUnit(other, "skillsets/alpha", "9.0.0");
    await succeed(["config", "set", "repository", "--value", other.root]);
    await succeed(["layer"]);
    expect(await read("CLAUDE.md")).toContain("skillsets/alpha 1.0.0");
    expect((await succeed(["status"])).repository).toBe(repo.root);
  });

  test("project-scoped repository preference takes precedence over the global default", async () => {
    await publish("alpha");
    const other = await makeGitRepository();
    cleanups.push(other.cleanup);
    await releaseGitUnit(other, "skillsets/alpha", "9.0.0");
    await succeed(["config", "set", "repository", "--value", other.root]);
    await succeed(["config", "set", "repository", "--value", repo.root, "--project", project.root]);
    await succeed(["layer", "alpha"]);
    expect(await read("CLAUDE.md")).toContain("skillsets/alpha 1.0.0");
  });

  test("status describes file ownership and drift without source access or state writes", async () => {
    await publish("alpha");
    await select();
    await succeed(["layer", "alpha"]);
    await fs.rm(repo.root, { recursive: true, force: true });
    await fs.writeFile(
      path.join(project.root, "CLAUDE.md"),
      (await read("CLAUDE.md")).replace("skillsets/alpha 1.0.0", "my edited instructions"),
    );
    const before = await projectSnapshot(project.root);
    const status = await succeed(["status", "--path", "CLAUDE.md"]);
    expect(status.owners).toContainEqual(
      expect.objectContaining({ layer: "alpha", state: "edited" }),
    );
    expect(status.path).toBe("CLAUDE.md");
    expect(await projectSnapshot(project.root)).toEqual(before);
  });

  test("init adopts into the checkout and applies locally without changing Git history", async () => {
    await publish("alpha");
    await select();
    await succeed(["layer", "alpha"]);
    await writeProjectFiles(project.root, {
      ".claude/skills/authored/SKILL.md": "authored skill\n",
    });
    const beforeHead = await repo.git("rev-parse", "HEAD");
    const beforeTags = await repo.git("tag", "--list");
    await succeed(["init", "captured"]);
    expect(
      await fs.readFile(
        path.join(repo.root, "skillsets/captured/inlined-skills/authored/SKILL.md"),
        "utf8",
      ),
    ).toBe("authored skill\n");
    expect(await repo.git("rev-parse", "HEAD")).toBe(beforeHead);
    expect(await repo.git("tag", "--list")).toBe(beforeTags);
    const status = await succeed(["status"]);
    expect(status.layers.map((layer: { name: string }) => layer.name)).toEqual([
      "alpha",
      "captured",
    ]);
    expect(status.layers[1].mode).toBe("local");
    expect(await read("CLAUDE.md")).toContain("skillsets/alpha 1.0.0");
  });

  test("init refuses an existing destination without losing original project content", async () => {
    await publish("captured");
    await select();
    await writeProjectFiles(project.root, { "CLAUDE.md": "original instructions\n" });
    const before = await projectSnapshot(project.root);
    expect((await invoke(["init", "captured"])).exitCode).toBe(1);
    expect(await projectSnapshot(project.root)).toEqual(before);
    expect(
      await fs.readFile(path.join(repo.root, "skillsets/captured/AGENTS.md"), "utf8"),
    ).toContain("skillsets/captured");
  });

  test("init restores original prose when generated blocks cannot be applied", async () => {
    await publish("alpha");
    await select();
    const original = "```\nunclosed authored prose\n";
    await writeProjectFiles(project.root, { "CLAUDE.md": original });
    const outcome = await succeed(["init", "captured"]);
    expect(outcome.refusals).toContainEqual(expect.objectContaining({ path: "CLAUDE.md" }));
    expect(
      await fs.readFile(path.join(repo.root, "skillsets/captured/AGENTS.md"), "utf8"),
    ).toContain("unclosed authored prose");
    expect(await read("CLAUDE.md")).toBe(original);
  });

  test("legacy cached source receives migration guidance and stays untouched", async () => {
    const dir = await writeSkillset(home, "legacy", { instructions: "legacy authored\n" });
    const before = await projectSnapshot(dir);
    const result = await invoke(["layer", "legacy"]);
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toMatch(/repository/i);
    expect(result.stdout).toMatch(/migrat|copy/i);
    expect(await projectSnapshot(dir)).toEqual(before);
    expect(await projectSnapshot(project.root)).toEqual({});
  });
});

test("full removal can clean ownership recorded for an unknown agent", async () => {
  await publish("alpha");
  await select();
  await succeed(["layer", "alpha"]);
  const manifest = JSON.parse(await read(".nori/manifest.json"));
  manifest.agents = ["future-agent"];
  await writeProjectFiles(project.root, { ".nori/manifest.json": JSON.stringify(manifest) });
  await fs.rm(repo.root, { recursive: true, force: true });
  await succeed(["unlayer", "--all"]);
  expect((await succeed(["status"])).layers).toEqual([]);
  expect(await fs.readdir(project.root)).not.toContain("CLAUDE.md");
});

test("init refuses external instruction links before capturing their content", async () => {
  await publish("alpha");
  await select();
  const external = path.join(home.home, "outside.md");
  await fs.writeFile(external, "outside instructions\n");
  await fs.symlink(external, path.join(project.root, "CLAUDE.md"));
  const result = await invoke(["init", "captured"]);
  expect(result.exitCode).toBe(1);
  expect(result.stdout).toMatch(/outside the project/i);
  expect(await fs.readFile(external, "utf8")).toBe("outside instructions\n");
  await expect(fs.access(path.join(repo.root, "skillsets/captured"))).rejects.toThrow();
});
