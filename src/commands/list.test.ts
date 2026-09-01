import fs from "node:fs/promises";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { listUnits } from "./list.js";
import { newSkillset } from "./new.js";
import { skillsetsDir } from "../core/paths.js";
import { makeTmpHome, permissionsApply, type TmpHome } from "../testing/tmpHome.js";

/** Drops a directory into the cache with whatever manifest text the test wants. */
const seedRawUnit = async (
  tmp: TmpHome,
  relativeDir: string,
  manifestText: string | null,
): Promise<void> => {
  const dir = path.join(skillsetsDir(tmp.env), relativeDir);
  await fs.mkdir(dir, { recursive: true });
  if (manifestText !== null) {
    await fs.writeFile(path.join(dir, "nori.json"), manifestText, "utf8");
  }
};

describe("listUnits", () => {
  let tmp: TmpHome;

  beforeEach(async () => {
    tmp = await makeTmpHome();
  });

  afterEach(async () => {
    await tmp.cleanup();
  });

  test("finds nothing when the cache directory has never been created", async () => {
    const result = await listUnits(tmp.env);

    expect(result.units).toEqual([]);
    expect(result.problems).toEqual([]);
  });

  test("finds nothing when the cache directory is empty", async () => {
    await fs.mkdir(skillsetsDir(tmp.env), { recursive: true });

    const result = await listUnits(tmp.env);

    expect(result.units).toEqual([]);
  });

  test("reports each created unit with its name, version and type", async () => {
    await newSkillset({ name: "alpha", version: "1.2.0" }, tmp.env);

    const result = await listUnits(tmp.env);

    expect(result.units).toEqual([{ name: "alpha", version: "1.2.0", type: "skillset" }]);
  });

  test("returns units in locale order, not whatever order the filesystem reports", async () => {
    // These three disagree between byte order (Zulu, _under, beta) and locale order (_under,
    // beta, Zulu), so an implementation that just passes the directory listing through cannot
    // pass. Directories are seeded raw because `new` would reject a name with a capital in it.
    for (const name of ["Zulu", "beta", "_under"]) {
      await seedRawUnit(tmp, name, JSON.stringify({ name, version: "1.0.0", type: "skillset" }));
    }

    const result = await listUnits(tmp.env);

    expect(result.units.map((unit) => unit.name)).toEqual(["_under", "beta", "Zulu"]);
  });

  test("ignores a directory that has no manifest, since the manifest is what makes a unit", async () => {
    await newSkillset({ name: "real" }, tmp.env);
    await seedRawUnit(tmp, "not-a-unit", null);

    const result = await listUnits(tmp.env);

    expect(result.units.map((unit) => unit.name)).toEqual(["real"]);
    expect(result.problems).toEqual([]);
  });

  test("ignores loose files sitting in the cache directory", async () => {
    await fs.mkdir(skillsetsDir(tmp.env), { recursive: true });
    await fs.writeFile(path.join(skillsetsDir(tmp.env), "stray.txt"), "hi", "utf8");

    const result = await listUnits(tmp.env);

    expect(result.units).toEqual([]);
    expect(result.problems).toEqual([]);
  });

  test("ignores dot-directories even when they hold a valid manifest", async () => {
    await newSkillset({ name: "real" }, tmp.env);
    await seedRawUnit(
      tmp,
      ".tmp-residue",
      JSON.stringify({ name: "residue", version: "1.0.0", type: "skillset" }),
    );

    const result = await listUnits(tmp.env);

    expect(result.units.map((unit) => unit.name)).toEqual(["real"]);
    expect(result.problems).toEqual([]);
  });

  test("does not descend into nested directories, so v1 bucket layouts are not resurrected", async () => {
    await seedRawUnit(
      tmp,
      path.join("personal", "foo"),
      JSON.stringify({ name: "foo", version: "1.0.0", type: "skillset" }),
    );

    const result = await listUnits(tmp.env);

    expect(result.units).toEqual([]);
    expect(result.problems).toEqual([]);
  });

  test.each([
    ["unparseable JSON", "{ not json"],
    ["an empty file", ""],
    ["a JSON null", "null"],
    ["a JSON array", "[]"],
    ["a schema-invalid manifest", JSON.stringify({ name: "broken" })],
    ["a bad version", JSON.stringify({ name: "broken", version: "^1", type: "skillset" })],
  ])(
    "keeps listing the healthy units and reports the one with %s",
    async (_label, manifestText) => {
      await newSkillset({ name: "healthy" }, tmp.env);
      await seedRawUnit(tmp, "broken", manifestText);

      const result = await listUnits(tmp.env);

      expect(result.units.map((unit) => unit.name)).toEqual(["healthy"]);
      expect(result.problems.map((problem) => problem.name)).toEqual(["broken"]);
    },
  );

  test.skipIf(!permissionsApply())(
    "keeps listing healthy units when one manifest cannot be opened at all",
    async () => {
      await newSkillset({ name: "healthy" }, tmp.env);
      await seedRawUnit(tmp, "unreadable", "{}");
      const locked = path.join(skillsetsDir(tmp.env), "unreadable", "nori.json");
      await fs.chmod(locked, 0o000);

      const result = await listUnits(tmp.env);

      await fs.chmod(locked, 0o644);
      expect(result.units.map((unit) => unit.name)).toEqual(["healthy"]);
      expect(result.problems.map((problem) => problem.name)).toEqual(["unreadable"]);
    },
  );

  test("keeps listing healthy units when a manifest path is a directory", async () => {
    await newSkillset({ name: "healthy" }, tmp.env);
    await fs.mkdir(path.join(skillsetsDir(tmp.env), "weird", "nori.json"), { recursive: true });

    const result = await listUnits(tmp.env);

    expect(result.units.map((unit) => unit.name)).toEqual(["healthy"]);
    expect(result.problems.map((problem) => problem.name)).toEqual(["weird"]);
  });

  test("lists a unit reached through a symlinked directory", async () => {
    const outside = path.join(tmp.home, "elsewhere");
    await fs.mkdir(outside, { recursive: true });
    await fs.writeFile(
      path.join(outside, "nori.json"),
      JSON.stringify({ name: "linked", version: "1.0.0", type: "skillset" }),
      "utf8",
    );
    await fs.mkdir(skillsetsDir(tmp.env), { recursive: true });
    await fs.symlink(outside, path.join(skillsetsDir(tmp.env), "linked"));

    const result = await listUnits(tmp.env);

    expect(result.units.map((unit) => unit.name)).toEqual(["linked"]);
  });

  test("explains what is wrong with a broken unit rather than only naming it", async () => {
    await seedRawUnit(tmp, "broken", "{ not json");

    const result = await listUnits(tmp.env);

    expect(result.problems[0]?.message).toContain(path.join(skillsetsDir(tmp.env), "broken"));
  });

  test("lists units of every type, not only skillsets", async () => {
    await seedRawUnit(
      tmp,
      "a-skill",
      JSON.stringify({ name: "a-skill", version: "1.0.0", type: "skill" }),
    );
    await seedRawUnit(
      tmp,
      "a-subagent",
      JSON.stringify({ name: "a-subagent", version: "1.0.0", type: "subagent" }),
    );

    const result = await listUnits(tmp.env);

    expect(result.units.map((unit) => unit.type)).toEqual(["skill", "subagent"]);
  });

  test("addresses a unit by its directory name when the manifest name disagrees", async () => {
    await seedRawUnit(
      tmp,
      "on-disk",
      JSON.stringify({ name: "in-manifest", version: "1.0.0", type: "skillset" }),
    );

    const result = await listUnits(tmp.env);

    expect(result.units.map((unit) => unit.name)).toEqual(["on-disk"]);
    expect(result.problems).toEqual([]);
  });
});
