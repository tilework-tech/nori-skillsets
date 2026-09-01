import fs from "node:fs/promises";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { newSkillset } from "./new.js";
import { parseManifest } from "../core/manifest.js";
import { skillsetsDir } from "../core/paths.js";
import { makeTmpHome, readdirSorted, type TmpHome } from "../testing/tmpHome.js";

const readManifest = async (dir: string): Promise<Record<string, unknown>> =>
  JSON.parse(await fs.readFile(path.join(dir, "nori.json"), "utf8"));

describe("newSkillset", () => {
  let tmp: TmpHome;

  beforeEach(async () => {
    tmp = await makeTmpHome();
  });

  afterEach(async () => {
    await tmp.cleanup();
  });

  test("creates a unit directory holding a manifest and an instruction file", async () => {
    const result = await newSkillset({ name: "my-skillset" }, tmp.env);

    if (!result.ok) {
      throw new Error(result.message);
    }
    expect(await readdirSorted(result.dir)).toEqual(["AGENTS.md", "nori.json"]);
  });

  test("writes a manifest that reads back through the manifest parser", async () => {
    const result = await newSkillset({ name: "my-skillset" }, tmp.env);

    if (!result.ok) {
      throw new Error(result.message);
    }
    const parsed = parseManifest(await readManifest(result.dir));
    if (!parsed.ok) {
      throw new Error(parsed.message);
    }
    expect(parsed.value.name).toBe("my-skillset");
    expect(parsed.value.type).toBe("skillset");
  });

  test("creates the unit underneath the skillsets directory", async () => {
    const result = await newSkillset({ name: "my-skillset" }, tmp.env);

    if (!result.ok) {
      throw new Error(result.message);
    }
    expect(await readdirSorted(skillsetsDir(tmp.env))).toEqual(["my-skillset"]);
  });

  test("records the optional fields it was given", async () => {
    const result = await newSkillset(
      {
        name: "my-skillset",
        version: "2.1.0",
        description: "does a thing",
        owner: "jane@corp.com",
        license: "Apache-2.0",
        keywords: ["alpha", "beta"],
      },
      tmp.env,
    );

    if (!result.ok) {
      throw new Error(result.message);
    }
    expect(await readManifest(result.dir)).toMatchObject({
      version: "2.1.0",
      description: "does a thing",
      owner: "jane@corp.com",
      license: "Apache-2.0",
      keywords: ["alpha", "beta"],
    });
  });

  test("omits unsupplied optional fields entirely instead of writing nulls", async () => {
    const result = await newSkillset({ name: "my-skillset" }, tmp.env);

    if (!result.ok) {
      throw new Error(result.message);
    }
    const manifest = await readManifest(result.dir);
    for (const field of [
      "description",
      "owner",
      "license",
      "keywords",
      "dependencies",
      "scripts",
    ]) {
      expect(manifest).not.toHaveProperty(field);
    }
  });

  test("rejects a name that is not filesystem-safe, explaining why", async () => {
    const result = await newSkillset({ name: "My Skillset" }, tmp.env);

    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error("unreachable");
    }
    expect(result.message).toMatch(/lowercase|uppercase/i);
  });

  test("creates no unit when the name is rejected", async () => {
    await newSkillset({ name: "My Skillset" }, tmp.env);

    expect(await readdirSorted(skillsetsDir(tmp.env))).toEqual([]);
  });

  test("rejects an explicit version that is not an exact semver version", async () => {
    const result = await newSkillset({ name: "my-skillset", version: "^1.0.0" }, tmp.env);

    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error("unreachable");
    }
    expect(result.message).toContain("^1.0.0");
  });

  test("names the conflicting path when a unit already exists", async () => {
    const first = await newSkillset({ name: "my-skillset" }, tmp.env);
    if (!first.ok) {
      throw new Error(first.message);
    }

    const second = await newSkillset({ name: "my-skillset" }, tmp.env);

    expect(second.ok).toBe(false);
    if (second.ok) {
      throw new Error("unreachable");
    }
    expect(second.message).toContain(first.dir);
  });

  test("leaves an existing unit untouched when the name collides", async () => {
    const first = await newSkillset({ name: "my-skillset", description: "original" }, tmp.env);
    if (!first.ok) {
      throw new Error(first.message);
    }
    await fs.writeFile(path.join(first.dir, "AGENTS.md"), "hand-written content", "utf8");

    await newSkillset({ name: "my-skillset", description: "replacement" }, tmp.env);

    expect(await fs.readFile(path.join(first.dir, "AGENTS.md"), "utf8")).toBe(
      "hand-written content",
    );
    expect(await readManifest(first.dir)).toMatchObject({ description: "original" });
  });

  test("fails when the target name is taken by a file, leaving the file intact", async () => {
    await fs.mkdir(skillsetsDir(tmp.env), { recursive: true });
    const collidingFile = path.join(skillsetsDir(tmp.env), "my-skillset");
    await fs.writeFile(collidingFile, "not a directory", "utf8");

    const result = await newSkillset({ name: "my-skillset" }, tmp.env);

    expect(result.ok).toBe(false);
    expect(await fs.readFile(collidingFile, "utf8")).toBe("not a directory");
  });
});
