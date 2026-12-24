import fs from "node:fs/promises";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { makeGitRepository, releaseGitUnit, type GitRepository } from "../testing/gitRepository.js";
import { projectSnapshot } from "../testing/projects.js";
import { runCli } from "../testing/runCli.js";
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
const publish = (name: string, version = "1.0.0", target: GitRepository = repo) =>
  releaseGitUnit(target, `skillsets/${name}`, version);
const layers = async () =>
  (
    (await succeed(["status"])).layers as Array<{
      name: string;
      version: string;
      sha?: string;
      pinned?: boolean;
    }>
  ).map(({ name, version, pinned }) => [name, version, pinned === true]);

describe("layering an exact release", () => {
  test("an unpinned skillset named constructor follows the latest release", async () => {
    await publish("constructor");
    await publish("constructor", "2.0.0");
    await select();
    await succeed(["layer", "constructor"]);
    expect(await layers()).toEqual([["constructor", "2.0.0", false]]);
  });

  test("installs an older release once a newer one is published", async () => {
    await publish("alpha");
    await publish("alpha", "2.0.0");
    await select();
    await succeed(["layer", "alpha@1.0.0"]);
    expect(await layers()).toEqual([["alpha", "1.0.0", true]]);
    expect(await read("CLAUDE.md")).toContain("skillsets/alpha 1.0.0");
    expect(await read("CLAUDE.md")).not.toContain("skillsets/alpha 2.0.0");
  });

  test("records the commit the pinned tag points at", async () => {
    const sha = await publish("alpha");
    await publish("alpha", "2.0.0");
    await select();
    await succeed(["layer", "alpha@1.0.0"]);
    const status = await succeed(["status"]);
    expect(status.layers[0].sha).toBe(sha);
  });

  test("keeps the pin when the stack is refreshed or another layer is added", async () => {
    await publish("alpha");
    await publish("beta");
    await select();
    await succeed(["layer", "alpha@1.0.0"]);
    await publish("alpha", "2.0.0");
    await publish("beta", "2.0.0");
    await succeed(["layer", "beta"]);
    expect(await layers()).toEqual([
      ["alpha", "1.0.0", true],
      ["beta", "2.0.0", false],
    ]);
    await publish("beta", "3.0.0");
    await succeed(["layer"]);
    expect(await layers()).toEqual([
      ["alpha", "1.0.0", true],
      ["beta", "3.0.0", false],
    ]);
    await succeed(["layer", "alpha"]);
    expect(await layers()).toEqual([
      ["alpha", "1.0.0", true],
      ["beta", "3.0.0", false],
    ]);
  });

  test("keeps the pin when another layer is removed", async () => {
    await publish("alpha");
    await publish("beta");
    await select();
    await succeed(["layer", "beta"]);
    await succeed(["layer", "alpha@1.0.0"]);
    await publish("alpha", "2.0.0");
    await succeed(["unlayer", "beta"]);
    await succeed(["layer"]);
    expect(await layers()).toEqual([["alpha", "1.0.0", true]]);
  });

  test("moves a pinned layer to another exact release in place", async () => {
    await publish("alpha");
    await publish("beta");
    await select();
    await succeed(["layer", "alpha@1.0.0"]);
    await succeed(["layer", "beta"]);
    await publish("alpha", "2.0.0");
    await publish("alpha", "3.0.0");
    await succeed(["layer", "alpha@2.0.0"]);
    expect(await layers()).toEqual([
      ["alpha", "2.0.0", true],
      ["beta", "1.0.0", false],
    ]);
  });

  test("an unpinned layer still follows the highest stable release", async () => {
    await publish("alpha");
    await publish("alpha", "2.0.0");
    await publish("alpha", "2.1.0-rc.1");
    await select();
    await succeed(["layer", "alpha"]);
    expect(await layers()).toEqual([["alpha", "2.0.0", false]]);
  });

  test("pins an exact prerelease", async () => {
    await publish("alpha");
    await publish("alpha", "2.1.0-rc.1");
    await select();
    await succeed(["layer", "alpha@2.1.0-rc.1"]);
    expect(await layers()).toEqual([["alpha", "2.1.0-rc.1", true]]);
  });

  test("refuses a release that was never published and changes nothing", async () => {
    await publish("alpha");
    await publish("alpha", "2.0.0");
    await select();
    await succeed(["layer", "alpha@1.0.0"]);
    const before = await projectSnapshot(project.root);
    const result = await invoke(["layer", "alpha@1.5.0"]);
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toContain("skillsets/alpha@1.5.0");
    expect(await projectSnapshot(project.root)).toEqual(before);
  });

  test("fails a refresh whose pinned tag was deleted rather than layering another release", async () => {
    await publish("alpha");
    await publish("alpha", "2.0.0");
    await select();
    await succeed(["layer", "alpha@1.0.0"]);
    await repo.git("tag", "-d", "skillsets/alpha@1.0.0");
    const before = await projectSnapshot(project.root);
    const result = await invoke(["layer"]);
    expect(result.exitCode).toBe(1);
    expect(await projectSnapshot(project.root)).toEqual(before);
  });

  test.each(["alpha@latest", "alpha@^1.0.0", "alpha@1.0", "alpha@v1.0.0", "alpha@"])(
    "refuses %s, which is not an exact version",
    async (spec) => {
      await publish("alpha");
      await select();
      const result = await invoke(["layer", spec]);
      expect(result.exitCode).not.toBe(0);
      expect(await projectSnapshot(project.root)).toEqual({});
    },
  );

  test("refuses an exact release together with --local", async () => {
    await publish("alpha");
    await select();
    const result = await invoke(["layer", "alpha@1.0.0", "--local"]);
    expect(result.exitCode).not.toBe(0);
  });

  test("reads a pinned layer from its own repository, never from a same-named one elsewhere", async () => {
    const other = await makeGitRepository();
    cleanups.push(other.cleanup);
    await publish("base");
    await publish("alpha");
    const wanted = await publish("alpha", "5.0.0", other);
    await select();
    await succeed(["layer", "base"]);
    const missing = await invoke(["layer", "alpha@5.0.0"]);
    expect(missing.exitCode).toBe(1);
    await succeed(["layer", "alpha@5.0.0", "--repository", other.root]);
    const sameName = await publish("alpha", "5.0.0");
    expect(sameName).not.toBe(wanted);
    await publish("alpha", "6.0.0", other);
    await succeed(["layer"]);
    const status = await succeed(["status"]);
    expect(status.layers[1]).toMatchObject({
      name: "alpha",
      version: "5.0.0",
      sha: wanted,
      pinned: true,
      repository: other.root,
    });
  });

  test("a manifest holding a pin declares a version older clients refuse", async () => {
    await publish("alpha");
    await select();
    await succeed(["layer", "alpha@1.0.0"]);
    const manifest = JSON.parse(await read(".nori/manifest.json"));
    expect(manifest.manifestVersion).toBe(5);
    await succeed(["unlayer", "alpha"]);
    await succeed(["layer", "alpha"]);
    expect(JSON.parse(await read(".nori/manifest.json")).manifestVersion).toBe(3);
  });
});
