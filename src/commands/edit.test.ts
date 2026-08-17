import fs from "node:fs/promises";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { editSkillset, type EditResult } from "./edit.js";
import { clearStack, removeLayer, switchStack } from "./stack.js";
import { compiledManifestPath, skillsetDir, skillsetsDir } from "../core/paths.js";
import { projectSnapshot } from "../testing/projects.js";
import { writeSkillset } from "../testing/skillsets.js";
import {
  makeTmpHome,
  makeTmpProject,
  readdirSorted,
  type TmpHome,
  type TmpProject,
} from "../testing/tmpHome.js";

let tmp: TmpHome;
let project: TmpProject;

beforeEach(async () => {
  tmp = await makeTmpHome();
  project = await makeTmpProject();
});

afterEach(async () => {
  await tmp.cleanup();
  await project.cleanup();
});

/** Unwraps a located skillset, failing the test with the reason it was refused. */
const located = (result: EditResult) => {
  if (!result.ok) {
    throw new Error(`expected a directory, got ${result.code}: ${result.message}`);
  }
  return result;
};

/** Unwraps a refusal, failing the test if a directory was unexpectedly reported. */
const refused = (result: EditResult) => {
  if (result.ok) {
    throw new Error(`expected a refusal, but it reported ${result.dir}`);
  }
  return result;
};

/** Compiles a stack into the project, failing the test if it could not be applied. */
const compileInto = async (...names: Array<string>): Promise<void> => {
  for (const name of names) {
    await writeSkillset(tmp, name, {
      instructions: `${name} instructions\n`,
      inlinedSkills: { [name]: { "SKILL.md": `${name} skill\n` } },
    });
  }
  const result = await switchStack({ root: project.root, names }, tmp.env);
  if (!result.ok) {
    throw new Error(`expected a compile, got ${result.code}: ${result.message}`);
  }
};

describe("locating a skillset by name", () => {
  test("reports a directory that is really there, holding that skillset", async () => {
    await writeSkillset(tmp, "alpha", { instructions: "alpha instructions\n" });

    const result = located(await editSkillset({ name: "alpha", root: project.root }, tmp.env));

    expect(result.name).toBe("alpha");
    expect(result.fromStack).toBe(false);
    await expect(fs.readFile(path.join(result.dir, "AGENTS.md"), "utf8")).resolves.toBe(
      "alpha instructions\n",
    );
  });

  test("still reports a skillset whose manifest is damaged, which is when it is needed most", async () => {
    const dir = await writeSkillset(tmp, "alpha", { rawManifest: "{ not json\n" });

    const result = located(await editSkillset({ name: "alpha", root: project.root }, tmp.env));

    expect(result.dir).toBe(dir);
  });

  test("still reports a skillset whose manifest is gone entirely", async () => {
    const dir = await writeSkillset(tmp, "alpha", { instructions: "alpha instructions\n" });
    await fs.rm(path.join(dir, "nori.json"));

    const result = located(await editSkillset({ name: "alpha", root: project.root }, tmp.env));

    expect(result.dir).toBe(dir);
  });

  test("answers about the name it was given, not the layer the folder happens to hold", async () => {
    await compileInto("omega");
    await writeSkillset(tmp, "alpha");

    const result = located(await editSkillset({ name: "alpha", root: project.root }, tmp.env));

    expect(result.name).toBe("alpha");
    expect(result.fromStack).toBe(false);
  });

  test("reports a name that is not in the cache, suggesting the name it resembles", async () => {
    await writeSkillset(tmp, "alpha");

    const result = refused(await editSkillset({ name: "alpah", root: project.root }, tmp.env));

    expect(result.code).toBe("SKILLSET_NOT_FOUND");
    expect(result.suggestions).toContain("alpha");
    expect(result.usage).toBe(false);
  });

  test("separates a name it cannot use from one it merely cannot find", async () => {
    const result = refused(await editSkillset({ name: "Alpha", root: project.root }, tmp.env));

    expect(result.code).toBe("INVALID_NAME");
    expect(result.usage).toBe(true);
  });

  test("does not offer a plain file in the cache as a skillset to edit", async () => {
    await fs.mkdir(skillsetsDir(tmp.env), { recursive: true });
    await fs.writeFile(path.join(skillsetsDir(tmp.env), "alpha"), "not a skillset\n", "utf8");

    const result = refused(await editSkillset({ name: "alpha", root: project.root }, tmp.env));

    expect(result.code).toBe("SKILLSET_NOT_FOUND");
  });

  test("creates nothing for a name that is not there", async () => {
    refused(await editSkillset({ name: "ghost", root: project.root }, tmp.env));

    expect(await readdirSorted(skillsetsDir(tmp.env))).toEqual([]);
  });

  test("changes nothing on disk", async () => {
    await compileInto("alpha");
    const cacheBefore = await projectSnapshot(skillsetsDir(tmp.env));
    const projectBefore = await projectSnapshot(project.root);

    located(await editSkillset({ name: "alpha", root: project.root }, tmp.env));
    located(await editSkillset({ root: project.root }, tmp.env));

    expect(await projectSnapshot(skillsetsDir(tmp.env))).toEqual(cacheBefore);
    expect(await projectSnapshot(project.root)).toEqual(projectBefore);
  });
});

describe("locating the layer a folder's changes belong in", () => {
  test("names the layer whose content wins, which is the last one compiled", async () => {
    // Compiled in reverse alphabetical order deliberately: an implementation that sorted the stack
    // would give the same answer as one that preserved it, and order is what decides who wins.
    await compileInto("omega", "alpha");

    const result = located(await editSkillset({ root: project.root }, tmp.env));

    expect(result.name).toBe("alpha");
    expect(result.dir).toBe(skillsetDir("alpha", tmp.env));
    expect(result.fromStack).toBe(true);
  });

  test("reads the recorded stack, not the compiled files, so it survives a clear", async () => {
    await compileInto("omega", "alpha");
    const cleared = await clearStack({ root: project.root }, tmp.env);
    expect(cleared.ok).toBe(true);

    const result = located(await editSkillset({ root: project.root }, tmp.env));

    expect(result.name).toBe("alpha");
  });

  test("refuses a folder nothing has ever been compiled into", async () => {
    const result = refused(await editSkillset({ root: project.root }, tmp.env));

    expect(result.code).toBe("NO_STACK");
    expect(result.message).toContain(project.root);
  });

  test("refuses a folder whose stack has been emptied", async () => {
    await compileInto("alpha");
    const emptied = await removeLayer({ root: project.root, name: "alpha" }, tmp.env);
    expect(emptied.ok).toBe(true);

    const result = refused(await editSkillset({ root: project.root }, tmp.env));

    expect(result.code).toBe("NO_STACK");
  });

  test("refuses when the layer it would name is no longer in the cache", async () => {
    await compileInto("omega", "alpha");
    await fs.rm(skillsetDir("alpha", tmp.env), { recursive: true });

    const result = refused(await editSkillset({ root: project.root }, tmp.env));

    expect(result.code).toBe("SKILLSET_NOT_FOUND");
    expect(result.message).toContain("alpha");
  });

  test("treats a layer name it cannot use as a damaged record, not as misuse", async () => {
    // The name came out of a hand-edited manifest rather than from the caller, so calling it a
    // usage error would tell them to fix an argument they never typed.
    await compileInto("alpha");
    await fs.writeFile(
      compiledManifestPath(project.root),
      `${JSON.stringify({
        manifestVersion: 1,
        layers: [{ name: "Alpha", version: "1.0.0" }],
        agents: ["claude"],
        files: [],
      })}\n`,
      "utf8",
    );

    const result = refused(await editSkillset({ root: project.root }, tmp.env));

    expect(result.code).toBe("INVALID_NAME");
    expect(result.usage).toBe(false);
  });

  test.each([
    ["one it cannot parse", "{ not json\n", "MANIFEST_UNPARSEABLE"],
    [
      "one a newer client wrote",
      `${JSON.stringify({ manifestVersion: 99, layers: [], agents: [], files: [] })}\n`,
      "MANIFEST_TOO_NEW",
    ],
  ])("reports %s rather than guessing a layer", async (_label, contents, code) => {
    await compileInto("alpha");
    await fs.writeFile(compiledManifestPath(project.root), contents, "utf8");

    const result = refused(await editSkillset({ root: project.root }, tmp.env));

    expect(result.code).toBe(code);
  });
});
