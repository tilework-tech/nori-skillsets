import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, test } from "vitest";

import { loadMetaSkill } from "./metaSkill.js";
import { templateMarkers } from "./template.js";

/**
 * The asset as this test finds it, derived independently of the module under test.
 *
 * Deliberately not `metaSkillDir()`: a module compared against its own idea of where the file lives
 * would agree with itself while shipping nothing.
 */
const ASSET = fileURLToPath(new URL("../../assets/meta-skill/SKILL.md", import.meta.url));

const shipped = (): Promise<string> => fs.readFile(ASSET, "utf8");

/** Unwraps the built-in layer, failing the test with whatever stopped it loading. */
const loaded = async () => {
  const result = await loadMetaSkill();
  if (result.layer === undefined) {
    throw new Error(`expected the bundled meta-skill, got problems: ${result.problems.join("; ")}`);
  }
  return result.layer;
};

/** The one skill the built-in layer contributes, or a failure naming what it contributed instead. */
const onlySkill = async () => {
  const layer = await loaded();
  const skill = layer.skills[0];
  if (layer.skills.length !== 1 || skill === undefined) {
    throw new Error(
      `expected exactly one skill, got ${layer.skills.map((s) => s.name).join(", ")}`,
    );
  }
  return skill;
};

describe("the meta-skill bundled with the package", () => {
  test("carries the skill body that actually ships, byte for byte", async () => {
    // The assertion v1's equivalent lacked. A guard phrased as "does not contain {{skills_dir}}"
    // passes for a body that never mentioned it; comparing against the file on disk fails if the
    // asset is renamed, truncated, lost, or rewritten on the way through.
    const skill = await onlySkill();
    const entry = skill.files.find((file) => file.relative === "SKILL.md");

    expect(entry?.contents).toBe(await shipped());
  });

  test("contributes the entry file and nothing else", async () => {
    // Every file under the asset directory is compiled into every project on the machine, so a
    // stray one — this repo puts a `docs.md` in every directory — would ship to every user.
    const skill = await onlySkill();

    expect(skill.files.map((file) => file.relative)).toEqual(["SKILL.md"]);
  });
});

describe("the shipped skill body", () => {
  /** The frontmatter block's top-level keys and values, which is all the format has at that level. */
  const frontmatter = async (): Promise<Map<string, string>> => {
    const body = await shipped();
    const match = /^---\n([\s\S]*?)\n---\n/.exec(body);
    if (match === null) {
      throw new Error("expected the body to open with a YAML frontmatter block");
    }
    const fields = new Map<string, string>();
    for (const line of (match[1] as string).split("\n")) {
      const field = /^([A-Za-z][A-Za-z0-9-]*):[ \t]*(.*)$/.exec(line);
      if (field !== null) {
        fields.set(field[1] as string, (field[2] as string).trim());
      }
    }
    return fields;
  };

  test("satisfies the frontmatter contract all three agents enforce", async () => {
    // The Agent Skills spec fixes six portable fields and Anthropic's packaging validator rejects
    // anything else outright; the spec and Cursor both require the name to match the parent folder;
    // and a description over 1024 characters is out of spec. Every one of these fails silently —
    // the file sits on disk and the agent never offers it.
    const fields = await frontmatter();

    expect([...fields.keys()].sort()).toEqual(["description", "name"]);
    // The declared name and the directory it is compiled into have to agree, or Claude Code and
    // Cursor both have the file on disk and never offer it.
    expect(fields.get("name")).toBe((await onlySkill()).name);
    expect((fields.get("description") ?? "").length).toBeGreaterThan(0);
    expect((fields.get("description") ?? "").length).toBeLessThanOrEqual(1024);
  });

  test("carries no template marker the compile would silently rewrite", async () => {
    // A fence protects nothing here: the template engine runs before any markdown parser, which is
    // exactly why v1 kept its syntax reference on the printing path instead of shipping it.
    expect(templateMarkers(await shipped())).toEqual([]);
  });
});

describe("a package whose asset did not ship", () => {
  const made: Array<string> = [];

  afterEach(async () => {
    for (const dir of made.splice(0)) {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  const emptyDir = async (): Promise<string> => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "nori-meta-"));
    made.push(dir);
    return dir;
  };

  test("contributes no layer, and says both what it wanted and where it looked", async () => {
    // Principle 7: a packaging defect must degrade the compile it affects, not wedge every folder
    // on the machine. CI is where the defect is meant to be caught. A directory that exists but
    // holds no entry file is the shape a half-extracted install takes.
    const dir = await emptyDir();
    await fs.writeFile(path.join(dir, "README.md"), "not the entry file\n", "utf8");

    const result = await loadMetaSkill({ NORI_META_SKILL_DIR: dir });

    expect(result.layer).toBeUndefined();
    expect(result.problems.join("\n")).toContain(dir);
    expect(result.problems.join("\n")).toContain("SKILL.md");
  });

  test("reports a file it had to skip once, not once per reader of the list", async () => {
    // The loader hands its problems to the layer, and the compiler prefixes a layer's problems with
    // its name. Returning them at the top level as well printed every degradation twice.
    const dir = await emptyDir();
    await fs.writeFile(path.join(dir, "SKILL.md"), "the real body\n", "utf8");
    await fs.writeFile(path.join(dir, "logo.bin"), Buffer.from([0xff, 0xfe, 0x00]));

    const result = await loadMetaSkill({ NORI_META_SKILL_DIR: dir });

    expect(result.problems).toEqual([]);
    expect(result.layer?.problems.filter((one) => one.includes("logo.bin"))).toHaveLength(1);
  });

  test("ignores a blank override rather than reading the working directory", async () => {
    const result = await loadMetaSkill({ NORI_META_SKILL_DIR: "   " });

    expect(result.layer).toBeDefined();
  });
});

describe("the packaged tarball", () => {
  test("is declared to carry the assets directory", async () => {
    // `tsc` copies no markdown into `dist/`, so without this the module resolves a path that exists
    // on a contributor's machine and in no install anywhere.
    const manifest = JSON.parse(
      await fs.readFile(fileURLToPath(new URL("../../package.json", import.meta.url)), "utf8"),
    ) as { files: Array<string> };

    expect(manifest.files).toContain("assets");
  });
});
