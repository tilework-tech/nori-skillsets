import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { loadCompiledManifest } from "./compiled.js";
import { applyOutputs, type ApplyRequest, type ApplySuccess } from "./output.js";
import { makeTmpProject, type TmpProject } from "../testing/tmpHome.js";

const SKILL = ".claude/skills/foo/SKILL.md";
const OTHER_SKILL = ".claude/skills/bar/SKILL.md";

/**
 * Every file in the project, as project-relative paths, sorted.
 *
 * Directories are not listed, so this cannot see a directory left behind empty. The tests that care
 * about pruning read `fs.readdir` directly.
 */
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
const apply = async (root: string, request: Partial<ApplyRequest>): Promise<ApplySuccess> => {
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

/** The manifest as recorded, failing the test if it could not be read. */
const claims = async (root: string) => {
  const load = await loadCompiledManifest(root);
  if (load.status !== "ok") {
    throw new Error(`expected a manifest, got ${load.status}`);
  }
  return load.manifest;
};

/** The paths the manifest currently claims nori-skillsets wrote. */
const claimedPaths = async (root: string): Promise<Array<string>> =>
  (await claims(root)).files.map((record) => record.path).sort();

describe("writing files nori-skillsets owns", () => {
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

  test("records which layer the file came from, so ownership can be answered later", async () => {
    await apply(project.root, {
      files: [{ path: SKILL, contents: "# foo\n", layer: "org-baseline" }],
    });

    expect((await claims(project.root)).files[0]?.layer).toBe("org-baseline");
  });

  test("records the stack and the targets it compiled for", async () => {
    await apply(project.root, {
      layers: [
        { name: "org-baseline", version: "3.1.0", sha: "abc123" },
        { name: "mine", version: "1.0.2" },
      ],
      agents: ["claude", "codex"],
      files: [{ path: SKILL, contents: "# foo\n", layer: "org-baseline" }],
    });

    const manifest = await claims(project.root);
    expect(manifest.layers).toEqual([
      { name: "org-baseline", version: "3.1.0", sha: "abc123" },
      { name: "mine", version: "1.0.2" },
    ]);
    expect(manifest.agents).toEqual(["claude", "codex"]);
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

  test("goes on claiming a file it had no reason to rewrite", async () => {
    // A no-op run that dropped the claim would hand every file back to the user, and the run after
    // it would refuse to touch any of them.
    await apply(project.root, { files: [{ path: SKILL, contents: "# foo\n", layer: "alpha" }] });

    await apply(project.root, { files: [{ path: SKILL, contents: "# foo\n", layer: "alpha" }] });

    expect(await claimedPaths(project.root)).toEqual([SKILL]);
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

describe("a file nori-skillsets did not write", () => {
  let project: TmpProject;

  beforeEach(async () => {
    project = await makeTmpProject();
    await fs.mkdir(path.dirname(path.join(project.root, SKILL)), { recursive: true });
    await fs.writeFile(path.join(project.root, SKILL), "hand written\n", "utf8");
  });

  afterEach(async () => {
    await project.cleanup();
  });

  test("survives a compile that wanted the same path", async () => {
    // A hand-written skill sitting in `.claude/skills/` has to survive every switch, or the first
    // run of this tool destroys work the user did before installing it.
    await apply(project.root, {
      files: [{ path: SKILL, contents: "generated\n", layer: "alpha" }],
    });

    expect(await fs.readFile(path.join(project.root, SKILL), "utf8")).toBe("hand written\n");
  });

  test("is reported as a path that was already spoken for", async () => {
    const result = await apply(project.root, {
      files: [{ path: SKILL, contents: "generated\n", layer: "alpha" }],
    });

    expect(result.refusals.map((refusal) => refusal.path)).toEqual([SKILL]);
    expect(result.refusals[0]?.code).toBe("PATH_UNMANAGED");
    expect(result.refusals[0]?.message).toContain(path.join(project.root, SKILL));
  });

  test("is still there after a later clear, because nori-skillsets never claimed it", async () => {
    await apply(project.root, {
      files: [{ path: SKILL, contents: "generated\n", layer: "alpha" }],
    });

    await apply(project.root, { files: [] });

    expect(await fs.readFile(path.join(project.root, SKILL), "utf8")).toBe("hand written\n");
    expect(await claimedPaths(project.root)).toEqual([]);
  });

  test("does not stop the rest of the compile from happening", async () => {
    // Refusing the whole run would let one edited file block every other layer from updating.
    const result = await apply(project.root, {
      files: [
        { path: SKILL, contents: "generated\n", layer: "alpha" },
        { path: OTHER_SKILL, contents: "also generated\n", layer: "alpha" },
      ],
    });

    expect(await fs.readFile(path.join(project.root, OTHER_SKILL), "utf8")).toBe(
      "also generated\n",
    );
    expect(result.written).toEqual([OTHER_SKILL]);
  });
});

describe("adopting a file that is already exactly what nori-skillsets would have written", () => {
  let project: TmpProject;

  beforeEach(async () => {
    project = await makeTmpProject();
    await fs.mkdir(path.dirname(path.join(project.root, SKILL)), { recursive: true });
    await fs.writeFile(path.join(project.root, SKILL), "hand written\n", "utf8");
  });

  afterEach(async () => {
    await project.cleanup();
  });

  test("is claimed without being rewritten", async () => {
    const before = await fs.stat(path.join(project.root, SKILL));

    const result = await apply(project.root, {
      adopt: true,
      files: [{ path: SKILL, contents: "hand written\n", layer: "alpha" }],
    });

    expect(result.refusals).toEqual([]);
    expect(await claimedPaths(project.root)).toEqual([SKILL]);
    // The inode is what discriminates "claimed it" from "rewrote it with the same bytes", because
    // the writer replaces a file by renaming a new one over it. An mtime comparison cannot: the
    // clock is too coarse to separate a stat from a write that follows it immediately.
    expect((await fs.stat(path.join(project.root, SKILL))).ino).toBe(before.ino);
    expect(result.written).toEqual([]);
    expect(result.unchanged).toEqual([SKILL]);
  });

  test("can then be updated by an ordinary compile, because the digest matches the file", async () => {
    await apply(project.root, {
      adopt: true,
      files: [{ path: SKILL, contents: "hand written\n", layer: "alpha" }],
    });

    await apply(project.root, {
      files: [{ path: SKILL, contents: "second version\n", layer: "alpha" }],
    });

    expect(await fs.readFile(path.join(project.root, SKILL), "utf8")).toBe("second version\n");
  });
});

describe("adopting a file whose contents are not what nori-skillsets would have written", () => {
  let project: TmpProject;

  beforeEach(async () => {
    project = await makeTmpProject();
    await fs.mkdir(path.dirname(path.join(project.root, SKILL)), { recursive: true });
    await fs.writeFile(path.join(project.root, SKILL), "hand written\n", "utf8");
  });

  afterEach(async () => {
    await project.cleanup();
  });

  test("is refused and left byte for byte as it was", async () => {
    // Adopting must never be a way to overwrite. The branch is reachable only when the bytes
    // already match, which is what makes "adopt cannot destroy anything" a property and not a
    // promise.
    const result = await apply(project.root, {
      adopt: true,
      files: [{ path: SKILL, contents: "generated\n", layer: "alpha" }],
    });

    expect(result.refusals[0]?.code).toBe("PATH_UNMANAGED");
    expect(await fs.readFile(path.join(project.root, SKILL), "utf8")).toBe("hand written\n");
    expect(await claimedPaths(project.root)).toEqual([]);
  });

  test("still reports an edit to a file nori-skillsets did write, rather than taking it over", async () => {
    await apply(project.root, { files: [{ path: OTHER_SKILL, contents: "v1\n", layer: "alpha" }] });
    await fs.writeFile(path.join(project.root, OTHER_SKILL), "edited by hand\n", "utf8");

    const result = await apply(project.root, {
      adopt: true,
      files: [{ path: OTHER_SKILL, contents: "v2\n", layer: "alpha" }],
    });

    expect(result.refusals[0]?.code).toBe("PATH_MODIFIED");
    expect(await fs.readFile(path.join(project.root, OTHER_SKILL), "utf8")).toBe(
      "edited by hand\n",
    );
  });
});

describe("a generated file the user edited afterwards", () => {
  let project: TmpProject;

  beforeEach(async () => {
    project = await makeTmpProject();
    await apply(project.root, {
      files: [{ path: SKILL, contents: "generated\n", layer: "alpha" }],
    });
    await fs.writeFile(path.join(project.root, SKILL), "generated\nplus my edit\n", "utf8");
  });

  afterEach(async () => {
    await project.cleanup();
  });

  test("is not overwritten by the next compile", async () => {
    await apply(project.root, {
      files: [{ path: SKILL, contents: "generated v2\n", layer: "alpha" }],
    });

    expect(await fs.readFile(path.join(project.root, SKILL), "utf8")).toBe(
      "generated\nplus my edit\n",
    );
  });

  test("is reported as an edit, so it can be promoted upstream rather than silently lost", async () => {
    const result = await apply(project.root, {
      files: [{ path: SKILL, contents: "generated v2\n", layer: "alpha" }],
    });

    expect(result.refusals.map((refusal) => refusal.path)).toEqual([SKILL]);
    expect(result.refusals[0]?.code).toBe("PATH_MODIFIED");
    expect(result.refusals[0]?.message).toContain(path.join(project.root, SKILL));
  });

  test("is reported even when the layer wanted exactly what was there before", async () => {
    // Nothing needs writing, so it would be easy to pass over. But the user is now carrying an edit
    // that no layer knows about, and the run that says nothing is the run that loses it.
    const result = await apply(project.root, {
      files: [{ path: SKILL, contents: "generated\n", layer: "alpha" }],
    });

    expect(result.refusals.map((refusal) => refusal.path)).toEqual([SKILL]);
    expect(await fs.readFile(path.join(project.root, SKILL), "utf8")).toBe(
      "generated\nplus my edit\n",
    );
  });

  test("stays claimed while its layer still wants the path, so the report stays precise", async () => {
    // Releasing the claim here would downgrade the next run's message from "you edited this" to
    // "something is in the way", which is the less useful of the two.
    await apply(project.root, {
      files: [{ path: SKILL, contents: "generated v2\n", layer: "alpha" }],
    });

    expect(await claimedPaths(project.root)).toEqual([SKILL]);
  });

  test("is not deleted when its layer goes away", async () => {
    await apply(project.root, { files: [] });

    expect(await fs.readFile(path.join(project.root, SKILL), "utf8")).toBe(
      "generated\nplus my edit\n",
    );
  });

  test("is handed back to the user, so nori-skillsets stops claiming it", async () => {
    const result = await apply(project.root, { files: [] });

    expect(result.kept.map((entry) => entry.path)).toEqual([SKILL]);
    expect(result.removed).toEqual([]);
    expect(result.refusals).toEqual([]);
    expect(await claimedPaths(project.root)).toEqual([]);
  });

  test("is then treated as the user's own file by a compile that wants that path again", async () => {
    await apply(project.root, { files: [] });

    const result = await apply(project.root, {
      files: [{ path: SKILL, contents: "generated v3\n", layer: "alpha" }],
    });

    expect(result.refusals.map((refusal) => refusal.path)).toEqual([SKILL]);
    expect(result.refusals[0]?.code).toBe("PATH_UNMANAGED");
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
    await apply(project.root, {
      files: [{ path: SKILL, contents: "generated\n", layer: "alpha" }],
    });

    const result = await apply(project.root, { files: [] });

    await expect(fs.readFile(path.join(project.root, SKILL), "utf8")).rejects.toThrow();
    expect(result.removed).toEqual([SKILL]);
    expect(await claimedPaths(project.root)).toEqual([]);
  });

  test("takes the directories it created away with it", async () => {
    await apply(project.root, {
      files: [{ path: SKILL, contents: "generated\n", layer: "alpha" }],
    });

    await apply(project.root, { files: [] });

    expect(await fs.readdir(project.root)).toEqual([".nori"]);
  });

  test("leaves a directory that still holds something the user put there", async () => {
    await apply(project.root, {
      files: [{ path: SKILL, contents: "generated\n", layer: "alpha" }],
    });
    const sibling = path.join(project.root, ".claude/skills/foo/notes.md");
    await fs.writeFile(sibling, "mine\n", "utf8");

    await apply(project.root, { files: [] });

    expect(await fs.readFile(sibling, "utf8")).toBe("mine\n");
  });

  test("prunes the empty directories below one the user has put a file in", async () => {
    // The prune walks up from the file it deleted, so it meets directories that are nori-skillsets' and
    // directories that are not in the same climb. Only emptiness decides which go.
    await apply(project.root, {
      files: [{ path: SKILL, contents: "generated\n", layer: "alpha" }],
    });
    const userFile = path.join(project.root, ".claude/notes.md");
    await fs.writeFile(userFile, "mine\n", "utf8");

    await apply(project.root, { files: [] });

    expect(await fs.readdir(path.join(project.root, ".claude"))).toEqual(["notes.md"]);
  });

  test("leaves a directory whose last remaining entry is a dotfile", async () => {
    // git cannot represent an empty directory, so a `.gitkeep` is somebody's deliberate decision.
    // Deleting it to make a prune succeed trades a cosmetic tidy-up for a functional regression.
    await apply(project.root, {
      files: [{ path: SKILL, contents: "generated\n", layer: "alpha" }],
    });
    const keep = path.join(project.root, ".claude/skills/foo/.gitkeep");
    await fs.writeFile(keep, "", "utf8");

    await apply(project.root, { files: [] });

    expect(await fs.readFile(keep, "utf8")).toBe("");
  });

  test("treats a file the user already deleted as gone rather than as a problem", async () => {
    await apply(project.root, {
      files: [{ path: SKILL, contents: "generated\n", layer: "alpha" }],
    });
    await fs.rm(path.join(project.root, SKILL));

    const result = await apply(project.root, { files: [] });

    expect(result.refusals).toEqual([]);
    expect(await claimedPaths(project.root)).toEqual([]);
  });

  test("refuses a recorded path the user has replaced with a directory of their own", async () => {
    // A recursive delete would take the user's file with it and report success. Removing the exact
    // path that was recorded is the only operation that cannot do that.
    await apply(project.root, {
      files: [{ path: SKILL, contents: "generated\n", layer: "alpha" }],
    });
    const asDirectory = path.join(project.root, SKILL);
    await fs.rm(asDirectory);
    await fs.mkdir(asDirectory);
    await fs.writeFile(path.join(asDirectory, "mine.md"), "the user's\n", "utf8");

    const result = await apply(project.root, { files: [] });

    expect(await fs.readFile(path.join(asDirectory, "mine.md"), "utf8")).toBe("the user's\n");
    expect(result.refusals.map((refusal) => refusal.path)).toEqual([SKILL]);
    expect(result.refusals[0]?.code).toBe("PATH_NOT_A_FILE");
  });

  test("keeps a refused path's claim complete enough to be read back", async () => {
    // A claim that survives a refusal has to survive it whole. A record rebuilt from the digest
    // alone loses its layer, and the manifest then fails its own schema on the next run — which
    // stops every later compile in that folder, for a refusal that was working as intended.
    await apply(project.root, {
      files: [{ path: SKILL, contents: "generated\n", layer: "alpha" }],
    });
    const asDirectory = path.join(project.root, SKILL);
    await fs.rm(asDirectory);
    await fs.mkdir(asDirectory);
    await apply(project.root, { files: [] });

    const result = await apply(project.root, { files: [] });

    expect(result.refusals.map((refusal) => refusal.code)).toEqual(["PATH_NOT_A_FILE"]);
    expect((await claims(project.root)).files).toEqual([
      { path: SKILL, sha256: expect.any(String), layer: "alpha" },
    ]);
  });

  test("with nothing left to produce, removes everything it owns and nothing else", async () => {
    // This is `clear`: it is the same code path as a compile with an empty desired set, so the two
    // cannot disagree about which files nori-skillsets considers its own.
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
    expect((await fs.readdir(project.root)).sort()).toEqual([".nori", "README.md"]);
  });

  test("takes away a shared file it had to create itself, rather than leaving an empty one", async () => {
    await apply(project.root, {
      blocks: [{ path: "CLAUDE.md", style: "html", layer: "alpha", body: "instructions" }],
    });

    await apply(project.root, { blocks: [] });

    await expect(fs.readFile(path.join(project.root, "CLAUDE.md"), "utf8")).rejects.toThrow();
  });

  test("finds a hash-comment block to remove, in a file no layer wants any more", async () => {
    // By the time a layer is gone, nothing in the request says which comment syntax that file
    // used. Looking for the wrong sentinels would leave the block behind and report it removed.
    await fs.writeFile(path.join(project.root, ".gitignore"), "node_modules/\n", "utf8");
    await apply(project.root, {
      blocks: [{ path: ".gitignore", style: "hash", layer: "alpha", body: ".claude/skills/" }],
    });

    await apply(project.root, { blocks: [] });

    expect(await fs.readFile(path.join(project.root, ".gitignore"), "utf8")).toBe(
      "node_modules/\n",
    );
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
    const file = path.join(project.root, "CLAUDE.md");
    await fs.writeFile(file, "rules above\n", "utf8");
    await apply(project.root, {
      blocks: [{ path: "CLAUDE.md", style: "html", layer: "alpha", body: "from alpha" }],
    });
    await fs.appendFile(file, "\nrules below\n", "utf8");

    await apply(project.root, {
      blocks: [{ path: "CLAUDE.md", style: "html", layer: "alpha", body: "from alpha v2" }],
    });

    expect(await fs.readFile(file, "utf8")).toBe(
      "rules above\n\n<!-- BEGIN NORI MANAGED BLOCK: alpha -->\nfrom alpha v2\n" +
        "<!-- END NORI MANAGED BLOCK: alpha -->\n\nrules below\n",
    );
  });

  test("writes the blocks in the order it was given them, not the order the layers are listed", async () => {
    const result = await apply(project.root, {
      layers: [
        { name: "beta", version: "1.0.0" },
        { name: "alpha", version: "1.0.0" },
      ],
      blocks: [
        { path: "CLAUDE.md", style: "html", layer: "alpha", body: "from alpha" },
        { path: "CLAUDE.md", style: "html", layer: "beta", body: "from beta" },
      ],
    });

    const text = await fs.readFile(path.join(project.root, "CLAUDE.md"), "utf8");
    expect(text).toContain("from alpha");
    expect(text).toContain("from beta");
    expect(text.indexOf("from alpha")).toBeLessThan(text.indexOf("from beta"));
    expect(result.written).toEqual(["CLAUDE.md"]);
  });

  test("writes into every shared file it was given, not just the first", async () => {
    await apply(project.root, {
      blocks: [
        { path: "CLAUDE.md", style: "html", layer: "alpha", body: "for claude" },
        { path: "AGENTS.md", style: "html", layer: "alpha", body: "for the rest" },
      ],
    });

    expect(await fs.readFile(path.join(project.root, "AGENTS.md"), "utf8")).toContain(
      "for the rest",
    );
    expect(await fs.readFile(path.join(project.root, "CLAUDE.md"), "utf8")).toContain("for claude");
  });

  test("drops one layer's block from a shared file and leaves the other's in place", async () => {
    await apply(project.root, {
      blocks: [
        { path: "CLAUDE.md", style: "html", layer: "alpha", body: "from alpha" },
        { path: "CLAUDE.md", style: "html", layer: "beta", body: "from beta" },
      ],
    });

    await apply(project.root, {
      blocks: [{ path: "CLAUDE.md", style: "html", layer: "beta", body: "from beta" }],
    });

    const text = await fs.readFile(path.join(project.root, "CLAUDE.md"), "utf8");
    expect(text).toContain("from beta");
    expect(text).not.toContain("alpha");
  });

  test("names the layer whose block was edited rather than only the file", async () => {
    // Hashing each layer's block on its own is what buys this. A per-file hash could only say that
    // something in the file changed, which does not tell anyone where to promote the edit.
    await apply(project.root, {
      blocks: [
        { path: "CLAUDE.md", style: "html", layer: "alpha", body: "from alpha" },
        { path: "CLAUDE.md", style: "html", layer: "beta", body: "from beta" },
      ],
    });
    const file = path.join(project.root, "CLAUDE.md");
    const edited = (await fs.readFile(file, "utf8")).replace("from beta", "from beta, edited");
    await fs.writeFile(file, edited, "utf8");

    const result = await apply(project.root, {
      blocks: [
        { path: "CLAUDE.md", style: "html", layer: "alpha", body: "from alpha v2" },
        { path: "CLAUDE.md", style: "html", layer: "beta", body: "from beta v2" },
      ],
    });

    expect(result.refusals[0]?.message).toContain("beta");
    expect(result.refusals[0]?.message).not.toContain("alpha");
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
    expect(result.refusals[0]?.code).toBe("BLOCK_MODIFIED");
  });

  test.each([
    ["a newline", "hello\n"],
    ["a blank line", "hello\n\n"],
  ])("leaves a block alone across runs when its body ends with %s", async (_name, body) => {
    // Compiled instruction text ends with a newline, and a body assembled from several sections
    // ends with a blank line, so both are the ordinary input rather than edge cases. Recording a
    // digest the reader can never reproduce refuses the block for ever — it cannot be updated, and
    // it cannot be cleared either.
    const block = { path: "CLAUDE.md", style: "html" as const, layer: "alpha", body };
    await apply(project.root, { blocks: [block] });

    const result = await apply(project.root, { blocks: [block] });

    expect(result.refusals).toEqual([]);
    expect(result.unchanged).toEqual(["CLAUDE.md"]);
  });

  test("refuses a block it has no record of writing even when no layer wants that name", async () => {
    // The compiled manifest is gitignored but the instruction file is not, so a colleague cloning
    // the repo has the blocks and none of the claims. Rewriting the region as a unit would take
    // every block they have with it, and a layer name nobody asked about is the case that hides.
    await fs.writeFile(
      path.join(project.root, "CLAUDE.md"),
      "user prose\n\n<!-- BEGIN NORI MANAGED BLOCK: org-baseline -->\nimportant org rules\n" +
        "<!-- END NORI MANAGED BLOCK: org-baseline -->\n",
      "utf8",
    );

    const result = await apply(project.root, {
      blocks: [{ path: "CLAUDE.md", style: "html", layer: "mine", body: "personal" }],
    });

    expect(await fs.readFile(path.join(project.root, "CLAUDE.md"), "utf8")).toContain(
      "important org rules",
    );
    expect(result.refusals.map((refusal) => refusal.code)).toEqual(["BLOCK_UNMANAGED"]);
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
    expect(result.refusals[0]?.code).toBe("BLOCK_UNMANAGED");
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

    expect(result.refusals[0]?.code).toBe("BLOCK_MALFORMED");
    expect(result.refusals[0]?.message).toContain(path.join(project.root, "CLAUDE.md"));
  });

  test("removes a block whose layer is gone without disturbing the user's prose", async () => {
    await fs.writeFile(path.join(project.root, "CLAUDE.md"), "my own rules\n", "utf8");
    await apply(project.root, {
      blocks: [{ path: "CLAUDE.md", style: "html", layer: "alpha", body: "from alpha" }],
    });

    const result = await apply(project.root, { blocks: [] });

    expect(await fs.readFile(path.join(project.root, "CLAUDE.md"), "utf8")).toBe("my own rules\n");
    expect(result.removed).toEqual(["CLAUDE.md"]);
  });

  test("does not take an edited block away with its layer", async () => {
    // Dropping a layer is not consent to discard what was written inside its block. Unlike a whole
    // file, a block cannot be handed back — leaving its sentinels unclaimed would refuse the file
    // forever — so nori-skillsets keeps the claim and keeps saying what happened.
    await apply(project.root, {
      blocks: [{ path: "CLAUDE.md", style: "html", layer: "alpha", body: "from alpha" }],
    });
    const file = path.join(project.root, "CLAUDE.md");
    const edited = (await fs.readFile(file, "utf8")).replace("from alpha", "my own wording");
    await fs.writeFile(file, edited, "utf8");

    const result = await apply(project.root, { blocks: [] });

    expect(await fs.readFile(file, "utf8")).toBe(edited);
    expect(result.refusals.map((refusal) => refusal.path)).toEqual(["CLAUDE.md"]);
    expect(result.kept).toEqual([]);
    expect(await claimedPaths(project.root)).toEqual(["CLAUDE.md"]);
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
    ["climbing out of the project", () => "../escaped.md"],
    [
      "naming somewhere else outright",
      (root: string) => path.join(path.dirname(root), `${path.basename(root)}-escaped.md`),
    ],
    ["reaching the parent through a subdirectory", () => ".claude/../../escaped.md"],
  ])("is refused when it is %s", async (_label, build) => {
    const escaping = build(project.root);

    const result = await apply(project.root, {
      files: [{ path: escaping, contents: "no\n", layer: "alpha" }],
    });

    expect(result.refusals.map((refusal) => refusal.path)).toEqual([escaping]);
    expect(result.refusals[0]?.code).toBe("PATH_ESCAPES_PROJECT");
    expect(result.written).toEqual([]);
    await expect(fs.stat(path.resolve(project.root, escaping))).rejects.toThrow();
  });

  test("is refused for a shared file too, not only a file nori-skillsets would own", async () => {
    const result = await apply(project.root, {
      blocks: [{ path: "../CLAUDE.md", style: "html", layer: "alpha", body: "no" }],
    });

    expect(result.refusals.map((refusal) => refusal.code)).toEqual(["PATH_ESCAPES_PROJECT"]);
    await expect(fs.stat(path.join(path.dirname(project.root), "CLAUDE.md"))).rejects.toThrow();
  });

  test("does not reject a file whose name merely starts with dots", async () => {
    const oddButFine = ".claude/skills/foo/..notes.md";

    const result = await apply(project.root, {
      files: [{ path: oddButFine, contents: "fine\n", layer: "alpha" }],
    });

    expect(result.written).toEqual([oddButFine]);
  });

  test("is refused when a claim in the manifest names it, rather than deleted", async () => {
    // Desired paths are checked on the way in, but a claim arrives from a file on disk that a user
    // can hand-edit. The removal path is the one that deletes, so it cannot trust its input either.
    const outside = path.join(path.dirname(project.root), `${path.basename(project.root)}-kept.md`);
    await fs.writeFile(outside, "the user's\n", "utf8");
    await apply(project.root, { files: [{ path: "inside.md", contents: "x\n", layer: "alpha" }] });
    const manifestFile = path.join(project.root, ".nori", "manifest.json");
    const manifest = JSON.parse(await fs.readFile(manifestFile, "utf8")) as {
      files: Array<{ path: string; sha256: string; layer: string }>;
    };
    const digest = createHash("sha256").update("the user's\n").digest("hex");
    manifest.files = [{ path: `../${path.basename(outside)}`, sha256: digest, layer: "alpha" }];
    await fs.writeFile(manifestFile, JSON.stringify(manifest), "utf8");

    const result = await apply(project.root, { files: [] });

    expect(await fs.readFile(outside, "utf8")).toBe("the user's\n");
    expect(result.refusals.map((refusal) => refusal.code)).toEqual(["PATH_ESCAPES_PROJECT"]);
    await fs.rm(outside, { force: true });
  });

  test("is refused when it would write into nori-skillsets' own state directory", async () => {
    const result = await apply(project.root, {
      files: [{ path: ".nori/manifest.json", contents: "no\n", layer: "alpha" }],
    });

    expect(result.refusals.map((refusal) => refusal.code)).toEqual(["PATH_ESCAPES_PROJECT"]);
    expect(result.written).toEqual([]);
  });
});

describe("a request that names the same path twice", () => {
  let project: TmpProject;

  beforeEach(async () => {
    project = await makeTmpProject();
  });

  afterEach(async () => {
    await project.cleanup();
  });

  test("refuses the file rather than letting one layer quietly win", async () => {
    // Spec §6.2 makes collisions across layers loud, and resolving them belongs to whoever computes
    // the desired set. Writing both here produces two manifest records for one path.
    const result = await apply(project.root, {
      files: [
        { path: SKILL, contents: "from alpha\n", layer: "alpha" },
        { path: SKILL, contents: "from beta\n", layer: "beta" },
      ],
    });

    expect(result.refusals.map((refusal) => refusal.code)).toEqual(["PATH_DUPLICATED"]);
    expect(result.written).toEqual([]);
  });
});

describe("a claimed path the user has turned into a symlink", () => {
  let project: TmpProject;

  beforeEach(async () => {
    project = await makeTmpProject();
  });

  afterEach(async () => {
    await project.cleanup();
  });

  test("is refused rather than unlinked, because the link is the user's", async () => {
    // Keeping dotfiles in a repository and symlinking them into place is ordinary. The writer
    // follows the link on the way in, so removal that deletes the link instead leaves nori-skillsets'
    // content in the target with nobody claiming it, and takes the user's link with it.
    await apply(project.root, {
      files: [{ path: SKILL, contents: "generated\n", layer: "alpha" }],
    });
    const target = path.join(project.root, "elsewhere.md");
    const claimed = path.join(project.root, SKILL);
    await fs.rename(claimed, target);
    await fs.symlink(target, claimed);

    const result = await apply(project.root, { files: [] });

    expect((await fs.lstat(claimed)).isSymbolicLink()).toBe(true);
    expect(result.refusals.map((refusal) => refusal.code)).toEqual(["PATH_NOT_A_FILE"]);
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
    expect(result.refusals[0]?.code).toBe("PATH_UNWRITABLE");
    expect(await claimedPaths(project.root)).toEqual([OTHER_SKILL]);
  });
});

describe("a manifest that cannot be trusted", () => {
  let project: TmpProject;

  beforeEach(async () => {
    project = await makeTmpProject();
    await apply(project.root, {
      files: [{ path: SKILL, contents: "generated\n", layer: "alpha" }],
    });
  });

  afterEach(async () => {
    await project.cleanup();
  });

  test("stops the compile rather than writing over files it can no longer account for", async () => {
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

  test("stops for a manifest written by a newer nori-skillsets, saying so", async () => {
    const file = path.join(project.root, ".nori", "manifest.json");
    const existing = JSON.parse(await fs.readFile(file, "utf8")) as Record<string, unknown>;
    await fs.writeFile(file, JSON.stringify({ ...existing, manifestVersion: 99 }), "utf8");

    const outcome = await applyOutputs({
      root: project.root,
      layers: [{ name: "alpha", version: "1.0.0" }],
      agents: ["claude"],
      files: [],
      blocks: [],
    });

    if (outcome.ok) {
      throw new Error("expected the compile to stop");
    }
    expect(outcome.code).toBe("MANIFEST_TOO_NEW");
  });
});

describe("writing managed keys into a shared JSON file", () => {
  const SETTINGS = ".claude/settings.json";
  let project: TmpProject;

  beforeEach(async () => {
    project = await makeTmpProject();
  });

  afterEach(async () => {
    await project.cleanup();
  });

  test("creates the file with the managed key when it does not exist", async () => {
    const hooks = {
      PreToolUse: [{ matcher: "Write", hooks: [{ type: "command", command: "echo" }] }],
    };

    const result = await apply(project.root, {
      mergeKeys: [{ path: SETTINGS, key: "hooks", value: hooks, layer: "alpha" }],
    });

    const content = JSON.parse(await fs.readFile(path.join(project.root, SETTINGS), "utf8"));
    expect(content).toEqual({ hooks });
    expect(result.written).toContain(SETTINGS);
  });

  test("preserves user-owned keys when writing a managed key", async () => {
    await fs.mkdir(path.join(project.root, ".claude"), { recursive: true });
    await fs.writeFile(
      path.join(project.root, SETTINGS),
      JSON.stringify({ permissions: { allow: ["Read"] }, model: "opus" }, null, 2),
      "utf8",
    );

    await apply(project.root, {
      mergeKeys: [{ path: SETTINGS, key: "hooks", value: { PreToolUse: [] }, layer: "alpha" }],
    });

    const content = JSON.parse(await fs.readFile(path.join(project.root, SETTINGS), "utf8"));
    expect(content.permissions).toEqual({ allow: ["Read"] });
    expect(content.model).toBe("opus");
    expect(content.hooks).toEqual({ PreToolUse: [] });
  });

  test("refuses a managed key the user has edited since nori-skillsets wrote it", async () => {
    await apply(project.root, {
      mergeKeys: [{ path: SETTINGS, key: "hooks", value: { old: true }, layer: "alpha" }],
    });
    const file = path.join(project.root, SETTINGS);
    const existing = JSON.parse(await fs.readFile(file, "utf8"));
    existing.hooks = { edited: true };
    await fs.writeFile(file, JSON.stringify(existing, null, 2), "utf8");

    const result = await apply(project.root, {
      mergeKeys: [{ path: SETTINGS, key: "hooks", value: { new: true }, layer: "alpha" }],
    });

    const content = JSON.parse(await fs.readFile(file, "utf8"));
    expect(content.hooks).toEqual({ edited: true });
    expect(result.refusals.some((r) => r.path === SETTINGS)).toBe(true);
  });

  test("removes the managed key when no layer wants it any more", async () => {
    await fs.mkdir(path.join(project.root, ".claude"), { recursive: true });
    await fs.writeFile(
      path.join(project.root, SETTINGS),
      JSON.stringify({ permissions: { allow: ["Read"] } }, null, 2),
      "utf8",
    );
    await apply(project.root, {
      mergeKeys: [{ path: SETTINGS, key: "hooks", value: { x: 1 }, layer: "alpha" }],
    });

    await apply(project.root, { mergeKeys: [] });

    const content = JSON.parse(await fs.readFile(path.join(project.root, SETTINGS), "utf8"));
    expect(content.hooks).toBeUndefined();
    expect(content.permissions).toEqual({ allow: ["Read"] });
  });

  test("records the merge key in the manifest", async () => {
    await apply(project.root, {
      mergeKeys: [{ path: SETTINGS, key: "hooks", value: { x: 1 }, layer: "alpha" }],
    });

    const manifest = await claims(project.root);
    const record = manifest.files.find((f) => f.mergeKey === "hooks");
    expect(record).toBeDefined();
    expect(record?.path).toBe(SETTINGS);
    expect(record?.layer).toBe("alpha");
  });

  test("leaves an unchanged managed key alone across runs", async () => {
    const hooks = { PreToolUse: [] };
    await apply(project.root, {
      mergeKeys: [{ path: SETTINGS, key: "hooks", value: hooks, layer: "alpha" }],
    });

    const result = await apply(project.root, {
      mergeKeys: [{ path: SETTINGS, key: "hooks", value: hooks, layer: "alpha" }],
    });

    expect(result.unchanged).toContain(SETTINGS);
  });
});

describe("project output cannot follow links outside its root", () => {
  let project: TmpProject;
  let outside: TmpProject;
  beforeEach(async () => {
    project = await makeTmpProject();
    outside = await makeTmpProject();
  });
  afterEach(async () => {
    await project.cleanup();
    await outside.cleanup();
  });

  test("refuses an agent directory symlink while applying other safe paths", async () => {
    await fs.symlink(outside.root, path.join(project.root, ".claude"));
    const result = await apply(project.root, {
      files: [
        { path: SKILL, contents: "generated\n", layer: "alpha" },
        { path: "safe.md", contents: "safe\n", layer: "alpha" },
      ],
    });
    expect(result.refusals).toContainEqual(
      expect.objectContaining({ path: SKILL, code: "PATH_ESCAPES_PROJECT" }),
    );
    expect(await fs.readdir(outside.root)).toEqual([]);
    expect(await fs.readFile(path.join(project.root, "safe.md"), "utf8")).toBe("safe\n");
  });

  test("refuses a shared instruction symlink without changing external prose", async () => {
    const target = path.join(outside.root, "instructions.md");
    await fs.writeFile(target, "outside prose\n");
    await fs.symlink(target, path.join(project.root, "CLAUDE.md"));
    const result = await apply(project.root, {
      blocks: [{ path: "CLAUDE.md", style: "html", layer: "alpha", body: "generated\n" }],
    });
    expect(result.refusals).toContainEqual(
      expect.objectContaining({ path: "CLAUDE.md", code: "PATH_ESCAPES_PROJECT" }),
    );
    expect(await fs.readFile(target, "utf8")).toBe("outside prose\n");
  });

  test("refuses an external shared JSON link without replacing keys", async () => {
    const target = path.join(outside.root, "settings.json");
    await fs.writeFile(target, '{"user":true}\n');
    await fs.mkdir(path.join(project.root, ".claude"));
    await fs.symlink(target, path.join(project.root, ".claude/settings.json"));
    const result = await apply(project.root, {
      mergeKeys: [{ path: ".claude/settings.json", key: "hooks", value: {}, layer: "alpha" }],
    });
    expect(result.refusals).toContainEqual(
      expect.objectContaining({ path: ".claude/settings.json", code: "PATH_ESCAPES_PROJECT" }),
    );
    expect(await fs.readFile(target, "utf8")).toBe('{"user":true}\n');
  });

  test("refuses linked project state before writing any output", async () => {
    await fs.symlink(outside.root, path.join(project.root, ".nori"));
    const result = await applyOutputs({
      root: project.root,
      layers: [],
      agents: [],
      blocks: [],
      files: [{ path: "safe.md", contents: "generated\n", layer: "alpha" }],
    });
    expect(result).toEqual(
      expect.objectContaining({
        ok: false,
        code: "MANIFEST_UNREADABLE",
        message: expect.stringMatching(/state.*outside/i),
      }),
    );
    expect(await fs.readdir(outside.root)).toEqual([]);
    expect(await fs.readdir(project.root)).toEqual([".nori"]);
  });

  test("removal does not follow a replaced output ancestor", async () => {
    await apply(project.root, {
      files: [{ path: SKILL, contents: "generated\n", layer: "alpha" }],
    });
    await fs.rename(path.join(project.root, ".claude"), path.join(outside.root, "agent"));
    await fs.symlink(path.join(outside.root, "agent"), path.join(project.root, ".claude"));
    const result = await apply(project.root, { files: [] });
    expect(result.refusals).toContainEqual(
      expect.objectContaining({ path: SKILL, code: "PATH_ESCAPES_PROJECT" }),
    );
    expect(await fs.readFile(path.join(outside.root, "agent/skills/foo/SKILL.md"), "utf8")).toBe(
      "generated\n",
    );
  });
});

// Each refusal message embeds the absolute project path, and these roots live under
// `nori-project-…` in the temp dir — never `nori-skillsets` — so only the renamed self-reference,
// not the interpolated path, can satisfy `toContain("nori-skillsets")`.
describe("naming itself in the refusals a user reads", () => {
  const SETTINGS = ".claude/settings.json";
  let project: TmpProject;

  beforeEach(async () => {
    project = await makeTmpProject();
  });

  afterEach(async () => {
    await project.cleanup();
  });

  test("calls itself nori-skillsets when it leaves an edited file alone", async () => {
    await apply(project.root, { files: [{ path: SKILL, contents: "v1\n", layer: "alpha" }] });
    await fs.writeFile(path.join(project.root, SKILL), "edited by hand\n", "utf8");

    const result = await apply(project.root, {
      files: [{ path: SKILL, contents: "v2\n", layer: "alpha" }],
    });

    expect(result.refusals[0]?.code).toBe("PATH_MODIFIED");
    expect(result.refusals[0]?.message).toContain("nori-skillsets");
  });

  test("calls itself nori-skillsets when it refuses a block it did not write", async () => {
    await fs.writeFile(
      path.join(project.root, "CLAUDE.md"),
      "<!-- BEGIN NORI MANAGED BLOCK: org -->\nrules\n<!-- END NORI MANAGED BLOCK: org -->\n",
      "utf8",
    );

    const result = await apply(project.root, {
      blocks: [{ path: "CLAUDE.md", style: "html", layer: "mine", body: "personal" }],
    });

    expect(result.refusals[0]?.code).toBe("BLOCK_UNMANAGED");
    expect(result.refusals[0]?.message).toContain("nori-skillsets");
  });

  test("calls itself nori-skillsets when it refuses an edited managed key", async () => {
    await apply(project.root, {
      mergeKeys: [{ path: SETTINGS, key: "hooks", value: { old: true }, layer: "alpha" }],
    });
    const file = path.join(project.root, SETTINGS);
    const existing = JSON.parse(await fs.readFile(file, "utf8"));
    existing.hooks = { edited: true };
    await fs.writeFile(file, JSON.stringify(existing, null, 2), "utf8");

    const result = await apply(project.root, {
      mergeKeys: [{ path: SETTINGS, key: "hooks", value: { updated: true }, layer: "alpha" }],
    });

    const refusal = result.refusals.find((r) => r.path === SETTINGS);
    expect(refusal?.code).toBe("MERGEKEY_MODIFIED");
    expect(refusal?.message).toContain("nori-skillsets");
  });
});
