import fs from "node:fs/promises";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { loadCompiledManifest } from "./compiled.js";
import { applyOutputs, type ApplyRequest, type ApplyResult } from "./output.js";
import { makeTmpProject, type TmpProject } from "../testing/tmpHome.js";

const SKILL = ".claude/skills/foo/SKILL.md";
const OTHER_SKILL = ".claude/skills/bar/SKILL.md";

/** Every file in the project, as project-relative paths, sorted. Directories are not listed. */
const readTree = async (root: string): Promise<Array<string>> => {
  const names = await fs.readdir(root, { recursive: true });
  const files: Array<string> = [];
  for (const name of names) {
    if ((await fs.stat(path.join(root, name))).isFile()) {
      files.push(name);
    }
  }
  return files.sort();
};

/** Applies an output set against a project, failing the test if the manifest could not be read. */
const apply = async (root: string, request: Partial<ApplyRequest>): Promise<ApplyResult> => {
  const outcome = await applyOutputs({
    root,
    layers: [{ name: "alpha", version: "1.0.0" }],
    agents: ["claude"],
    files: [],
    blocks: [],
    ...request,
  });
  if (!outcome.ok) {
    throw new Error(`expected an apply, got ${outcome.code}: ${outcome.message}`);
  }
  return outcome;
};

/** The paths the manifest currently claims nori wrote. */
const claimedPaths = async (root: string): Promise<Array<string>> => {
  const load = await loadCompiledManifest(root);
  if (load.status !== "ok") {
    throw new Error(`expected a manifest, got ${load.status}`);
  }
  return load.manifest.files.map((record) => record.path).sort();
};

describe("writing files nori owns", () => {
  let project: TmpProject;

  beforeEach(async () => {
    project = await makeTmpProject();
  });

  afterEach(async () => {
    await project.cleanup();
  });

  test("creates the file and the directories leading to it", async () => {
    const result = await apply(project.root, {
      files: [{ path: SKILL, contents: "# foo\n", layer: "alpha" }],
    });

    expect(await fs.readFile(path.join(project.root, SKILL), "utf8")).toBe("# foo\n");
    expect(result.written).toEqual([SKILL]);
  });

  test("records what it wrote, so a later run knows the file is its own", async () => {
    await apply(project.root, { files: [{ path: SKILL, contents: "# foo\n", layer: "alpha" }] });

    expect(await claimedPaths(project.root)).toEqual([SKILL]);
  });

  test("leaves an unchanged file alone instead of rewriting identical bytes", async () => {
    await apply(project.root, { files: [{ path: SKILL, contents: "# foo\n", layer: "alpha" }] });
    const before = await fs.stat(path.join(project.root, SKILL));

    const result = await apply(project.root, {
      files: [{ path: SKILL, contents: "# foo\n", layer: "alpha" }],
    });

    expect(result.unchanged).toEqual([SKILL]);
    expect((await fs.stat(path.join(project.root, SKILL))).ino).toBe(before.ino);
  });

  test("updates a file whose content the layer changed", async () => {
    await apply(project.root, { files: [{ path: SKILL, contents: "old\n", layer: "alpha" }] });

    const result = await apply(project.root, {
      files: [{ path: SKILL, contents: "new\n", layer: "alpha" }],
    });

    expect(await fs.readFile(path.join(project.root, SKILL), "utf8")).toBe("new\n");
    expect(result.written).toEqual([SKILL]);
  });

  test("writes the file again when the user deleted it", async () => {
    await apply(project.root, { files: [{ path: SKILL, contents: "# foo\n", layer: "alpha" }] });
    await fs.rm(path.join(project.root, SKILL));

    const result = await apply(project.root, {
      files: [{ path: SKILL, contents: "# foo\n", layer: "alpha" }],
    });

    expect(await fs.readFile(path.join(project.root, SKILL), "utf8")).toBe("# foo\n");
    expect(result.refusals).toEqual([]);
  });

  test("does not treat a file whose line endings changed under it as edited", async () => {
    // A Windows checkout, or `core.autocrlf`, rewrites line endings in files nobody touched.
    // Reporting that as an edit would refuse to compile for a change the user did not make.
    await apply(project.root, { files: [{ path: SKILL, contents: "a\nb\n", layer: "alpha" }] });
    await fs.writeFile(path.join(project.root, SKILL), "a\r\nb\r\n", "utf8");

    const result = await apply(project.root, {
      files: [{ path: SKILL, contents: "a\nb\n", layer: "alpha" }],
    });

    expect(result.refusals).toEqual([]);
    expect(result.unchanged).toEqual([SKILL]);
  });
});

describe("a file nori did not write", () => {
  let project: TmpProject;

  beforeEach(async () => {
    project = await makeTmpProject();
  });

  afterEach(async () => {
    await project.cleanup();
  });

  test("survives a compile that wanted the same path", async () => {
    // A hand-written skill sitting in `.claude/skills/` has to survive every switch, or the first
    // run of this tool destroys work the user did before installing it.
    await fs.mkdir(path.dirname(path.join(project.root, SKILL)), { recursive: true });
    await fs.writeFile(path.join(project.root, SKILL), "hand written\n", "utf8");

    await apply(project.root, { files: [{ path: SKILL, contents: "generated\n", layer: "alpha" }] });

    expect(await fs.readFile(path.join(project.root, SKILL), "utf8")).toBe("hand written\n");
  });

  test("is reported with the path that stopped the compile", async () => {
    await fs.mkdir(path.dirname(path.join(project.root, SKILL)), { recursive: true });
    await fs.writeFile(path.join(project.root, SKILL), "hand written\n", "utf8");

    const result = await apply(project.root, {
      files: [{ path: SKILL, contents: "generated\n", layer: "alpha" }],
    });

    expect(result.refusals.map((refusal) => refusal.path)).toEqual([SKILL]);
    expect(result.refusals[0]?.message).toContain(path.join(project.root, SKILL));
  });

  test("is never claimed by the manifest, so a later clear cannot delete it", async () => {
    await fs.mkdir(path.dirname(path.join(project.root, SKILL)), { recursive: true });
    await fs.writeFile(path.join(project.root, SKILL), "hand written\n", "utf8");

    await apply(project.root, { files: [{ path: SKILL, contents: "generated\n", layer: "alpha" }] });

    expect(await claimedPaths(project.root)).toEqual([]);
  });

  test("does not stop the rest of the compile from happening", async () => {
    // Refusing the whole run would let one edited file block every other layer from updating.
    await fs.mkdir(path.dirname(path.join(project.root, SKILL)), { recursive: true });
    await fs.writeFile(path.join(project.root, SKILL), "hand written\n", "utf8");

    const result = await apply(project.root, {
      files: [
        { path: SKILL, contents: "generated\n", layer: "alpha" },
        { path: OTHER_SKILL, contents: "also generated\n", layer: "alpha" },
      ],
    });

    expect(await fs.readFile(path.join(project.root, OTHER_SKILL), "utf8")).toBe("also generated\n");
    expect(result.written).toEqual([OTHER_SKILL]);
  });
});

describe("a generated file the user edited afterwards", () => {
  let project: TmpProject;

  beforeEach(async () => {
    project = await makeTmpProject();
    await apply(project.root, { files: [{ path: SKILL, contents: "generated\n", layer: "alpha" }] });
    await fs.writeFile(path.join(project.root, SKILL), "generated\nplus my edit\n", "utf8");
  });

  afterEach(async () => {
    await project.cleanup();
  });

  test("is not overwritten by the next compile", async () => {
    await apply(project.root, { files: [{ path: SKILL, contents: "generated v2\n", layer: "alpha" }] });

    expect(await fs.readFile(path.join(project.root, SKILL), "utf8")).toBe(
      "generated\nplus my edit\n",
    );
  });

  test("is reported so the edit can be promoted upstream rather than silently lost", async () => {
    const result = await apply(project.root, {
      files: [{ path: SKILL, contents: "generated v2\n", layer: "alpha" }],
    });

    expect(result.refusals.map((refusal) => refusal.path)).toEqual([SKILL]);
    expect(result.refusals[0]?.message).toContain(path.join(project.root, SKILL));
  });

  test("is not deleted when its layer goes away", async () => {
    await apply(project.root, { files: [] });

    expect(await fs.readFile(path.join(project.root, SKILL), "utf8")).toBe(
      "generated\nplus my edit\n",
    );
  });

  test("is handed back to the user, so nori stops claiming it", async () => {
    const result = await apply(project.root, { files: [] });

    expect(result.kept.map((entry) => entry.path)).toEqual([SKILL]);
    expect(await claimedPaths(project.root)).toEqual([]);
  });

  test("is then treated as the user's own file by a compile that wants that path again", async () => {
    await apply(project.root, { files: [] });

    const result = await apply(project.root, {
      files: [{ path: SKILL, contents: "generated v3\n", layer: "alpha" }],
    });

    expect(result.refusals.map((refusal) => refusal.path)).toEqual([SKILL]);
    expect(await fs.readFile(path.join(project.root, SKILL), "utf8")).toBe(
      "generated\nplus my edit\n",
    );
  });
});

describe("removing what a compile no longer produces", () => {
  let project: TmpProject;

  beforeEach(async () => {
    project = await makeTmpProject();
  });

  afterEach(async () => {
    await project.cleanup();
  });

  test("deletes the file and stops claiming it", async () => {
    await apply(project.root, { files: [{ path: SKILL, contents: "generated\n", layer: "alpha" }] });

    const result = await apply(project.root, { files: [] });

    await expect(fs.readFile(path.join(project.root, SKILL), "utf8")).rejects.toThrow();
    expect(result.removed).toEqual([SKILL]);
    expect(await claimedPaths(project.root)).toEqual([]);
  });

  test("takes the directories it created away with it", async () => {
    await apply(project.root, { files: [{ path: SKILL, contents: "generated\n", layer: "alpha" }] });

    await apply(project.root, { files: [] });

    expect(await fs.readdir(project.root)).toEqual([".nori"]);
  });

  test("leaves a directory that still holds something the user put there", async () => {
    await apply(project.root, { files: [{ path: SKILL, contents: "generated\n", layer: "alpha" }] });
    const sibling = path.join(project.root, ".claude/skills/foo/notes.md");
    await fs.writeFile(sibling, "mine\n", "utf8");

    await apply(project.root, { files: [] });

    expect(await fs.readFile(sibling, "utf8")).toBe("mine\n");
  });

  test("with nothing left to produce, removes everything it owns and nothing else", async () => {
    // This is `clear`: it is the same code path as a compile with an empty desired set, so the two
    // cannot disagree about which files nori considers its own.
    await fs.writeFile(path.join(project.root, "README.md"), "the user's\n", "utf8");
    await apply(project.root, {
      files: [
        { path: SKILL, contents: "generated\n", layer: "alpha" },
        { path: OTHER_SKILL, contents: "also generated\n", layer: "alpha" },
      ],
      blocks: [{ path: "CLAUDE.md", style: "html", layer: "alpha", body: "instructions" }],
    });

    await apply(project.root, { files: [], blocks: [] });

    expect(await readTree(project.root)).toEqual([
      path.join(".nori", ".gitignore"),
      path.join(".nori", "manifest.json"),
      "README.md",
    ]);
  });

  test("takes away a shared file it had to create itself, rather than leaving an empty one", async () => {
    await apply(project.root, {
      blocks: [{ path: "CLAUDE.md", style: "html", layer: "alpha", body: "instructions" }],
    });

    await apply(project.root, { blocks: [] });

    await expect(fs.readFile(path.join(project.root, "CLAUDE.md"), "utf8")).rejects.toThrow();
  });
});

describe("writing blocks into a file the user also owns", () => {
  let project: TmpProject;

  beforeEach(async () => {
    project = await makeTmpProject();
  });

  afterEach(async () => {
    await project.cleanup();
  });

  test("keeps the prose already in the file, above and below", async () => {
    await fs.writeFile(path.join(project.root, "CLAUDE.md"), "my own rules\n", "utf8");

    await apply(project.root, {
      blocks: [{ path: "CLAUDE.md", style: "html", layer: "alpha", body: "from alpha" }],
    });

    expect(await fs.readFile(path.join(project.root, "CLAUDE.md"), "utf8")).toContain(
      "my own rules\n",
    );
  });

  test("writes one block per layer, in the order the layers were stacked", async () => {
    await apply(project.root, {
      layers: [
        { name: "alpha", version: "1.0.0" },
        { name: "beta", version: "1.0.0" },
      ],
      blocks: [
        { path: "CLAUDE.md", style: "html", layer: "alpha", body: "from alpha" },
        { path: "CLAUDE.md", style: "html", layer: "beta", body: "from beta" },
      ],
    });

    const text = await fs.readFile(path.join(project.root, "CLAUDE.md"), "utf8");
    expect(text.indexOf("from alpha")).toBeLessThan(text.indexOf("from beta"));
  });

  test("records each layer's block separately, so one edit does not condemn the others", async () => {
    await apply(project.root, {
      blocks: [
        { path: "CLAUDE.md", style: "html", layer: "alpha", body: "from alpha" },
        { path: "CLAUDE.md", style: "html", layer: "beta", body: "from beta" },
      ],
    });

    const load = await loadCompiledManifest(project.root);
    if (load.status !== "ok") {
      throw new Error(`expected a manifest, got ${load.status}`);
    }
    expect(load.manifest.files.filter((record) => record.block !== undefined)).toHaveLength(2);
  });

  test("refuses the file when the user edited inside one of the blocks", async () => {
    await apply(project.root, {
      blocks: [{ path: "CLAUDE.md", style: "html", layer: "alpha", body: "from alpha" }],
    });
    const file = path.join(project.root, "CLAUDE.md");
    const edited = (await fs.readFile(file, "utf8")).replace("from alpha", "from alpha, edited");
    await fs.writeFile(file, edited, "utf8");

    const result = await apply(project.root, {
      blocks: [{ path: "CLAUDE.md", style: "html", layer: "alpha", body: "from alpha v2" }],
    });

    expect(await fs.readFile(file, "utf8")).toBe(edited);
    expect(result.refusals.map((refusal) => refusal.path)).toEqual(["CLAUDE.md"]);
  });

  test("refuses a block bearing its sentinels that it has no record of writing", async () => {
    await fs.writeFile(
      path.join(project.root, "CLAUDE.md"),
      "<!-- BEGIN NORI MANAGED BLOCK: alpha -->\nfrom nowhere\n" +
        "<!-- END NORI MANAGED BLOCK: alpha -->\n",
      "utf8",
    );

    const result = await apply(project.root, {
      blocks: [{ path: "CLAUDE.md", style: "html", layer: "alpha", body: "from alpha" }],
    });

    expect(result.refusals.map((refusal) => refusal.path)).toEqual(["CLAUDE.md"]);
    expect(await fs.readFile(path.join(project.root, "CLAUDE.md"), "utf8")).toContain(
      "from nowhere",
    );
  });

  test("refuses a file whose sentinels the user broke, naming it", async () => {
    await fs.writeFile(
      path.join(project.root, "CLAUDE.md"),
      "<!-- BEGIN NORI MANAGED BLOCK: alpha -->\nhalf a block\n",
      "utf8",
    );

    const result = await apply(project.root, {
      blocks: [{ path: "CLAUDE.md", style: "html", layer: "alpha", body: "from alpha" }],
    });

    expect(result.refusals[0]?.message).toContain(path.join(project.root, "CLAUDE.md"));
  });

  test("removes a block whose layer is gone without disturbing the user's prose", async () => {
    await fs.writeFile(path.join(project.root, "CLAUDE.md"), "my own rules\n", "utf8");
    await apply(project.root, {
      blocks: [{ path: "CLAUDE.md", style: "html", layer: "alpha", body: "from alpha" }],
    });

    await apply(project.root, { blocks: [] });

    expect(await fs.readFile(path.join(project.root, "CLAUDE.md"), "utf8")).toBe("my own rules\n");
  });
});

describe("a desired path that does not belong to the project", () => {
  let project: TmpProject;

  beforeEach(async () => {
    project = await makeTmpProject();
  });

  afterEach(async () => {
    await project.cleanup();
  });

  test.each([
    ["climbing out of the project", "../escaped.md"],
    ["naming somewhere else outright", path.join(path.sep, "tmp", "escaped.md")],
    ["reaching the parent through a subdirectory", ".claude/../../escaped.md"],
  ])("is refused when it is %s", async (_label, escaping) => {
    const result = await apply(project.root, {
      files: [{ path: escaping, contents: "no\n", layer: "alpha" }],
    });

    expect(result.refusals.map((refusal) => refusal.path)).toEqual([escaping]);
    expect(result.written).toEqual([]);
  });

  test("does not reject a file whose name merely starts with dots", async () => {
    const oddButFine = ".claude/skills/foo/..notes.md";

    const result = await apply(project.root, {
      files: [{ path: oddButFine, contents: "fine\n", layer: "alpha" }],
    });

    expect(result.written).toEqual([oddButFine]);
  });
});

describe("when a file cannot be written at all", () => {
  let project: TmpProject;

  beforeEach(async () => {
    project = await makeTmpProject();
  });

  afterEach(async () => {
    await project.cleanup();
  });

  test("does not record a file it failed to write", async () => {
    // A manifest claiming a file that is not there sends the next run looking for drift that
    // nobody caused, which is what teaches people to reach for a force flag.
    await fs.mkdir(path.join(project.root, ".claude/skills"), { recursive: true });
    await fs.writeFile(path.join(project.root, ".claude/skills/foo"), "in the way\n", "utf8");

    const result = await apply(project.root, {
      files: [
        { path: SKILL, contents: "generated\n", layer: "alpha" },
        { path: OTHER_SKILL, contents: "also generated\n", layer: "alpha" },
      ],
    });

    expect(result.refusals.map((refusal) => refusal.path)).toEqual([SKILL]);
    expect(await claimedPaths(project.root)).toEqual([OTHER_SKILL]);
  });
});

describe("a manifest that cannot be trusted", () => {
  let project: TmpProject;

  beforeEach(async () => {
    project = await makeTmpProject();
  });

  afterEach(async () => {
    await project.cleanup();
  });

  test("stops the compile rather than writing over files it can no longer account for", async () => {
    await apply(project.root, { files: [{ path: SKILL, contents: "generated\n", layer: "alpha" }] });
    await fs.writeFile(path.join(project.root, ".nori", "manifest.json"), "{ not json", "utf8");

    const outcome = await applyOutputs({
      root: project.root,
      layers: [{ name: "alpha", version: "1.0.0" }],
      agents: ["claude"],
      files: [{ path: SKILL, contents: "generated v2\n", layer: "alpha" }],
      blocks: [],
    });

    expect(outcome.ok).toBe(false);
    expect(await fs.readFile(path.join(project.root, SKILL), "utf8")).toBe("generated\n");
  });
});
