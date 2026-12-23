import fs from "node:fs/promises";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import {
  COMPILED_MANIFEST_VERSION,
  TEXT_MANIFEST_VERSION,
  loadCompiledManifest,
  saveCompiledManifest,
  type CompiledManifest,
} from "./compiled.js";
import { compiledManifestPath, compiledStateDir } from "./paths.js";
import { makeTmpProject, type TmpProject } from "../testing/tmpHome.js";

const SAMPLE: CompiledManifest = {
  manifestVersion: TEXT_MANIFEST_VERSION,
  layers: [
    { name: "org-baseline", version: "3.1.0", sha: "abc123" },
    { name: "amol-personal", version: "1.0.2" },
  ],
  agents: ["claude", "codex"],
  files: [
    { path: ".claude/skills/foo/SKILL.md", sha256: "a".repeat(64), layer: "org-baseline" },
    { path: "CLAUDE.md", sha256: "b".repeat(64), layer: "org-baseline", block: "org-baseline" },
  ],
};

/** Puts a manifest file on disk directly, standing in for one another version of the tool wrote. */
const seedManifest = async (project: TmpProject, contents: string): Promise<string> => {
  const file = compiledManifestPath(project.root);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, contents, "utf8");
  return file;
};

describe("the compiled manifest", () => {
  let project: TmpProject;

  beforeEach(async () => {
    project = await makeTmpProject();
  });

  afterEach(async () => {
    await project.cleanup();
  });

  test("reads back everything it was asked to record", async () => {
    await saveCompiledManifest(project.root, SAMPLE);

    const load = await loadCompiledManifest(project.root);

    if (load.status !== "ok") {
      throw new Error(`expected ok, got ${load.status}`);
    }
    expect(load.manifest).toEqual(SAMPLE);
  });

  test("reports a project that has never been compiled as absent rather than as a problem", async () => {
    expect((await loadCompiledManifest(project.root)).status).toBe("absent");
  });

  test("survives being copied to another directory, the way a project folder is", async () => {
    // The manifest is folder-local precisely so it outlives `cp -r`, a worktree, and a move. The
    // original is deleted first, so an implementation that searched upwards for a `.nori` would
    // find nothing rather than quietly answering for the directory above.
    await saveCompiledManifest(project.root, SAMPLE);
    const elsewhere = path.join(project.root, "copy");
    await fs.cp(compiledStateDir(project.root), path.join(elsewhere, ".nori"), {
      recursive: true,
    });
    await fs.rm(compiledStateDir(project.root), { recursive: true });

    const load = await loadCompiledManifest(elsewhere);

    if (load.status !== "ok") {
      throw new Error(`expected ok, got ${load.status}`);
    }
    expect(load.manifest).toEqual(SAMPLE);
  });

  test("keeps a field a newer nori-skillsets added, so it is not lost by a read and a write", async () => {
    // Two clients sharing a folder is ordinary — a newer CLI in one shell, an older one in another.
    // Stripping what it does not recognise makes the older client silently destructive.
    await seedManifest(project, JSON.stringify({ ...SAMPLE, projectRequires: ["org-baseline"] }));
    const load = await loadCompiledManifest(project.root);
    if (load.status !== "ok") {
      throw new Error(`expected ok, got ${load.status}`);
    }

    await saveCompiledManifest(project.root, load.manifest);

    const written = JSON.parse(
      await fs.readFile(compiledManifestPath(project.root), "utf8"),
    ) as Record<string, unknown>;
    expect(written.projectRequires).toEqual(["org-baseline"]);
  });

  describe("a manifest this version cannot understand", () => {
    test("is refused rather than read as far as it parses", async () => {
      const file = await seedManifest(
        project,
        JSON.stringify({ ...SAMPLE, manifestVersion: COMPILED_MANIFEST_VERSION + 1 }),
      );

      const load = await loadCompiledManifest(project.root);

      if (load.status !== "failed") {
        throw new Error(`expected failed, got ${load.status}`);
      }
      expect(load.code).toBe("MANIFEST_TOO_NEW");
      expect(load.message).toContain(file);
      expect(load.message).toContain(`manifestVersion ${COMPILED_MANIFEST_VERSION + 1}`);
      expect(load.message).toContain(`understands ${COMPILED_MANIFEST_VERSION}`);
    });

    test("is refused even when the rest of it is nothing this version could parse", async () => {
      // The remedy differs: a newer manifest means upgrade the CLI, a broken one means delete it
      // and recompile. Deciding by shape first would send the reader to the wrong one.
      await seedManifest(
        project,
        JSON.stringify({ manifestVersion: COMPILED_MANIFEST_VERSION + 1, files: "no" }),
      );

      const load = await loadCompiledManifest(project.root);

      if (load.status !== "failed") {
        throw new Error(`expected failed, got ${load.status}`);
      }
      expect(load.code).toBe("MANIFEST_TOO_NEW");
    });
  });

  describe("a manifest that cannot be read at all", () => {
    test("names the file it could not parse", async () => {
      const file = await seedManifest(project, "{ not json");

      const load = await loadCompiledManifest(project.root);

      if (load.status !== "failed") {
        throw new Error(`expected failed, got ${load.status}`);
      }
      expect(load.code).toBe("MANIFEST_UNPARSEABLE");
      expect(load.message).toContain(file);
    });

    test("names the file when it parses but is not a manifest", async () => {
      const file = await seedManifest(
        project,
        JSON.stringify({ manifestVersion: COMPILED_MANIFEST_VERSION, files: "no" }),
      );

      const load = await loadCompiledManifest(project.root);

      if (load.status !== "failed") {
        throw new Error(`expected failed, got ${load.status}`);
      }
      expect(load.code).toBe("MANIFEST_INVALID");
      expect(load.message).toContain(file);
    });

    test("is never quietly replaced with an empty one", async () => {
      const file = await seedManifest(project, "{ not json");

      await loadCompiledManifest(project.root);

      expect(await fs.readFile(file, "utf8")).toBe("{ not json");
    });
  });

  describe("keeping nori-skillsets' own state out of the user's repository", () => {
    test("ignores itself instead of asking the user to ignore it", async () => {
      await saveCompiledManifest(project.root, SAMPLE);

      expect(
        await fs.readFile(path.join(compiledStateDir(project.root), ".gitignore"), "utf8"),
      ).toBe("*\n");
    });

    test("leaves an existing ignore file alone rather than rewriting it every save", async () => {
      await saveCompiledManifest(project.root, SAMPLE);
      const ignoreFile = path.join(compiledStateDir(project.root), ".gitignore");
      await fs.writeFile(ignoreFile, "*\n!keep-me\n", "utf8");

      await saveCompiledManifest(project.root, SAMPLE);

      expect(await fs.readFile(ignoreFile, "utf8")).toBe("*\n!keep-me\n");
    });
  });
});

describe("a record that would not survive being read back", () => {
  let project: TmpProject;

  beforeEach(async () => {
    project = await makeTmpProject();
  });

  afterEach(async () => {
    await project.cleanup();
  });

  test("is refused at the moment of saving, leaving the previous manifest readable", async () => {
    // The schema says every field is non-empty, but `z.infer` erases refinements, so a caller can
    // hand over an empty layer name and type-check. Writing it means the *next* load fails, and
    // every later compile in that folder aborts before touching anything — a working-as-intended
    // save permanently wedging a folder, remediable only by deleting the file by hand.
    await saveCompiledManifest(project.root, SAMPLE);

    await expect(
      saveCompiledManifest(project.root, {
        ...SAMPLE,
        files: [{ path: "CLAUDE.md", sha256: "c".repeat(64), layer: "" }],
      }),
    ).rejects.toThrow(/layer/);

    const load = await loadCompiledManifest(project.root);
    if (load.status !== "ok") {
      throw new Error(`expected the previous manifest, got ${load.status}`);
    }
    expect(load.manifest).toEqual(SAMPLE);
  });
});
