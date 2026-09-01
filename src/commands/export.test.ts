import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { exportSkillset, type ExportResult } from "./export.js";
import { buildPlugin } from "../core/plugin.js";
import { readSkillset } from "../core/skillset.js";
import { projectSnapshot, projectTree } from "../testing/projects.js";
import { writeSkillset } from "../testing/skillsets.js";
import { makeTmpHome, permissionsApply, readdirSorted, type TmpHome } from "../testing/tmpHome.js";

let tmp: TmpHome;
let scratch: string;

beforeEach(async () => {
  tmp = await makeTmpHome();
  scratch = await fs.mkdtemp(path.join(os.tmpdir(), "nori-export-"));
});

afterEach(async () => {
  await tmp.cleanup();
  await fs.rm(scratch, { recursive: true, force: true });
});

/** A destination path inside the scratch area that nothing has created yet. */
const destination = (name = "out"): string => path.join(scratch, name);

/** Unwraps an export, failing the test with the reason it was refused. */
const exported = (result: ExportResult) => {
  if (!result.ok) {
    throw new Error(`expected an export, got ${result.code}: ${result.message}`);
  }
  return result;
};

/** Unwraps a refusal, failing the test if the export unexpectedly succeeded. */
const refused = (result: ExportResult) => {
  if (result.ok) {
    throw new Error(`expected a refusal, but a plugin was written to ${result.dir}`);
  }
  return result;
};

const read = (dir: string, relative: string): Promise<string> =>
  fs.readFile(path.join(dir, relative), "utf8");

const isThere = async (target: string): Promise<boolean> =>
  fs.stat(target).then(
    () => true,
    () => false,
  );

describe("writing the plugin out", () => {
  test("puts on disk exactly the plugin the compile describes, and nothing beside it", async () => {
    // The writer's whole job. Spot-checking paths would let it drop a file, invent one, or write
    // contents that are not what the compile produced, so the two are compared outright.
    await writeSkillset(tmp, "alpha", {
      instructions: "always run the tests\n",
      inlinedSkills: { greet: { "SKILL.md": "say hello\n", "reference/table.md": "rows\n" } },
      inlinedSubagents: { checker: "check things\n" },
      commands: { review: "review it\n" },
    });
    const dir = destination();

    exported(await exportSkillset({ name: "alpha", dir }, tmp.env));

    const source = await readSkillset("alpha", tmp.env);
    if (!source.ok) {
      throw new Error(`the fixture did not read back: ${source.message}`);
    }
    const wanted = buildPlugin(source.skillset);
    expect(await projectTree(dir)).toEqual(wanted.files.map((file) => file.path).sort());
    expect(await projectSnapshot(dir)).toEqual(
      Object.fromEntries(wanted.files.map((file) => [file.path, file.contents])),
    );
  });

  test("creates the directories a nested file needs on the way to writing it", async () => {
    await writeSkillset(tmp, "alpha", {
      inlinedSkills: { greet: { "SKILL.md": "hi\n", "reference/deep/table.md": "rows\n" } },
    });
    const dir = destination();

    exported(await exportSkillset({ name: "alpha", dir }, tmp.env));

    await expect(read(dir, "skills/greet/reference/deep/table.md")).resolves.toBe("rows\n");
  });

  test("carries a materialized dependency's skill, not only the authored ones", async () => {
    await writeSkillset(tmp, "alpha", {
      inlinedSkills: { mine: { "SKILL.md": "authored\n" } },
      skills: { theirs: { version: "1.2.0", files: { "SKILL.md": "materialized\n" } } },
    });
    const dir = destination();

    exported(await exportSkillset({ name: "alpha", dir }, tmp.env));

    await expect(read(dir, "skills/theirs/SKILL.md")).resolves.toBe("materialized\n");
  });

  test("reports a directory that is really there, holding that plugin", async () => {
    await writeSkillset(tmp, "alpha", { version: "2.1.0" });
    const dir = destination();

    const result = exported(await exportSkillset({ name: "alpha", dir }, tmp.env));

    const written = JSON.parse(await read(result.dir, ".claude-plugin/plugin.json")) as {
      name: string;
      version: string;
    };
    expect(written).toMatchObject({ name: "alpha", version: "2.1.0" });
  });

  test("turns the instruction prose into a skill and says that it did", async () => {
    await writeSkillset(tmp, "alpha", { instructions: "always run the tests\n" });
    const dir = destination();

    const result = exported(await exportSkillset({ name: "alpha", dir }, tmp.env));

    await expect(read(dir, "skills/instructions/SKILL.md")).resolves.toContain(
      "always run the tests",
    );
    expect(result.notes.map((note) => note.code)).toEqual(["INSTRUCTIONS_BECAME_SKILL"]);
  });

  test("exports what it can and names what it skipped, rather than refusing outright", async () => {
    await writeSkillset(tmp, "alpha", {
      inlinedSkills: { good: { "SKILL.md": "fine\n" }, broken: { "NOTES.md": "no entry file\n" } },
    });
    const dir = destination();

    const result = exported(await exportSkillset({ name: "alpha", dir }, tmp.env));

    await expect(read(dir, "skills/good/SKILL.md")).resolves.toBe("fine\n");
    expect(await isThere(path.join(dir, "skills", "broken"))).toBe(false);
    expect(result.notes.map((note) => note.message).join("\n")).toContain("broken");
  });
});

describe("refusing to write over anything", () => {
  test("refuses a destination that already exists, leaving every byte of it alone", async () => {
    // The hazard this closes is well documented elsewhere: MkDocs erased a home directory, Jekyll
    // documents that it removes files it did not create, and clean-webpack-plugin deleted outside
    // the project with its safety flag off. Creating the directory is the only claim made here, so
    // there is no state in which this verb deletes anything.
    await writeSkillset(tmp, "alpha", { inlinedSkills: { greet: { "SKILL.md": "hi\n" } } });
    const dir = destination();
    await fs.mkdir(path.join(dir, "nested"), { recursive: true });
    await fs.writeFile(path.join(dir, "precious.txt"), "do not lose me\n", "utf8");
    await fs.writeFile(path.join(dir, "nested", "deep.txt"), "nor me\n", "utf8");
    const before = await projectSnapshot(dir);

    const result = refused(await exportSkillset({ name: "alpha", dir }, tmp.env));

    expect(result.code).toBe("ALREADY_EXISTS");
    expect(result.usage).toBe(false);
    expect(await projectSnapshot(dir)).toEqual(before);
  });

  test("refuses a destination taken by a plain file", async () => {
    await writeSkillset(tmp, "alpha");
    const dir = destination();
    await fs.writeFile(dir, "in the way\n", "utf8");

    const result = refused(await exportSkillset({ name: "alpha", dir }, tmp.env));

    expect(result.code).toBe("ALREADY_EXISTS");
    await expect(fs.readFile(dir, "utf8")).resolves.toBe("in the way\n");
  });

  test("names the missing parent rather than building a tree nobody asked for", async () => {
    await writeSkillset(tmp, "alpha");
    const parent = path.join(scratch, "absent");

    const result = refused(
      await exportSkillset({ name: "alpha", dir: path.join(parent, "out") }, tmp.env),
    );

    expect(result.code).toBe("PARENT_UNUSABLE");
    expect(result.message).toMatch(/does not exist/);
    expect(await isThere(parent)).toBe(false);
    expect(await readdirSorted(scratch)).toEqual([]);
  });

  test("says so differently when the parent is a file rather than absent", async () => {
    // Two causes with two different remedies — create the directory, or stop routing through a
    // file — so the same code carrying the same sentence would answer only one of them.
    await writeSkillset(tmp, "alpha");
    const parent = path.join(scratch, "notes.txt");
    await fs.writeFile(parent, "not a directory\n", "utf8");

    const result = refused(
      await exportSkillset({ name: "alpha", dir: path.join(parent, "out") }, tmp.env),
    );

    expect(result.code).toBe("PARENT_UNUSABLE");
    expect(result.message).toMatch(/not a directory/);
    await expect(fs.readFile(parent, "utf8")).resolves.toBe("not a directory\n");
  });

  test.skipIf(!permissionsApply())(
    "reports an unwritable parent instead of letting a bare errno out",
    async () => {
      await writeSkillset(tmp, "alpha");
      const parent = path.join(scratch, "readonly");
      await fs.mkdir(parent);
      await fs.chmod(parent, 0o500);

      const result = refused(
        await exportSkillset({ name: "alpha", dir: path.join(parent, "out") }, tmp.env),
      );

      await fs.chmod(parent, 0o700);
      expect(result.code).toBe("DESTINATION_UNWRITABLE");
      expect(result.message).toContain(parent);
    },
  );

  test("removes the half-written plugin when a write fails part way through", async () => {
    // Refusing an existing destination is what makes this matter: an abandoned directory would
    // block the obvious retry at a path the user never created, with no flag to override it.
    // The unwritable file is one whose name a filesystem accepts but whose atomic-write temp name,
    // which is the original plus a pid and a random suffix, is longer than a name may be.
    await writeSkillset(tmp, "alpha", {
      inlinedSkills: {
        greet: { "SKILL.md": "hi\n", [`${"n".repeat(250)}.md`]: "unwritable\n" },
      },
    });
    const dir = destination();

    await expect(exportSkillset({ name: "alpha", dir }, tmp.env)).rejects.toThrow();

    expect(await isThere(dir)).toBe(false);
  });
});

describe("refusing before anything is created", () => {
  test("leaves no directory behind when the skillset is not in the cache", async () => {
    await writeSkillset(tmp, "alpha");
    const dir = destination();

    const result = refused(await exportSkillset({ name: "alpah", dir }, tmp.env));

    expect(result.code).toBe("SKILLSET_NOT_FOUND");
    expect(result.suggestions).toContain("alpha");
    expect(await isThere(dir)).toBe(false);
  });

  test("separates a name it cannot use from one it merely cannot find", async () => {
    const dir = destination();

    const result = refused(await exportSkillset({ name: "Alpha", dir }, tmp.env));

    expect(result.code).toBe("INVALID_NAME");
    expect(result.usage).toBe(true);
    expect(await isThere(dir)).toBe(false);
  });

  test("refuses a skillset whose manifest cannot be read, and writes nothing", async () => {
    await writeSkillset(tmp, "alpha", { rawManifest: "{ not json\n" });
    const dir = destination();

    const result = refused(await exportSkillset({ name: "alpha", dir }, tmp.env));

    expect(result.code).toBe("SKILLSET_INVALID");
    expect(await isThere(dir)).toBe(false);
  });
});

describe("a name nori accepts that a plugin cannot carry", () => {
  test.each([["with.dot"], ["with_underscore"]])(
    "refuses %s rather than quietly renaming it",
    async (name) => {
      // Rewriting would collide — `a.b` and `a_b` both become `a-b` — and would change the
      // `/name:skill` prefix an agent sees, so the export refuses and the user renames deliberately.
      await writeSkillset(tmp, name);
      const dir = destination();

      const result = refused(await exportSkillset({ name, dir }, tmp.env));

      expect(result.code).toBe("NAME_NOT_PORTABLE");
      expect(result.usage).toBe(true);
      expect(await isThere(dir)).toBe(false);
    },
  );

  test("names the remedy, which is the next action a reader can actually take", async () => {
    await writeSkillset(tmp, "with.dot");

    const result = refused(await exportSkillset({ name: "with.dot", dir: destination() }, tmp.env));

    expect(result.message).toContain("with.dot");
    expect(result.message).toMatch(/hyphen/i);
    expect(result.message).toContain("fork with.dot");
  });

  test("refuses the same way whether or not the cache holds that name", async () => {
    // Reading first would answer `SKILLSET_NOT_FOUND` here, which sends the reader off to check a
    // spelling when the name could never have been exported under any spelling.
    const result = refused(await exportSkillset({ name: "with.dot", dir: destination() }, tmp.env));

    expect(result.code).toBe("NAME_NOT_PORTABLE");
  });

  test.each([["with-hyphen"], ["with--double-hyphen"], ["a"], ["a1"]])(
    "exports %s, which is inside the rule the refusal states",
    async (name) => {
      // `with--double-hyphen` is the regression: it is lowercase letters, digits and hyphens, so a
      // refusal quoting that rule and then rejecting it leaves the reader with nothing to change.
      await writeSkillset(tmp, name);
      const dir = destination();

      exported(await exportSkillset({ name, dir }, tmp.env));

      const written = JSON.parse(await read(dir, ".claude-plugin/plugin.json")) as { name: string };
      expect(written.name).toBe(name);
    },
  );
});
