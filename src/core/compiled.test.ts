import fs from "node:fs/promises";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import {
  COMPILED_MANIFEST_VERSION,
  loadCompiledManifest,
  saveCompiledManifest,
  type CompiledManifest,
} from "./compiled.js";
import { compiledManifestPath, compiledStateDir } from "./paths.js";
import { makeTmpProject, type TmpProject } from "../testing/tmpHome.js";

const SAMPLE: CompiledManifest = {
  manifestVersion: COMPILED_MANIFEST_VERSION,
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
    // The manifest is folder-local precisely so it outlives `cp -r`, a worktree, and a move. A
    // global path table keyed on the old absolute path would answer for the wrong directory here.
    await saveCompiledManifest(project.root, SAMPLE);
    const elsewhere = path.join(project.root, "copy");
    await fs.cp(compiledStateDir(project.root), path.join(elsewhere, ".nori"), {
      recursive: true,
    });

    const load = await loadCompiledManifest(elsewhere);

    if (load.status !== "ok") {
      throw new Error(`expected ok, got ${load.status}`);
    }
    expect(load.manifest).toEqual(SAMPLE);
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
      expect(load.message).toContain(file);
      expect(load.message).toContain(String(COMPILED_MANIFEST_VERSION));
      expect(load.message).toContain(String(COMPILED_MANIFEST_VERSION + 1));
    });

    test("is a different failure from a manifest that is merely broken", async () => {
      // The remedy differs: a newer manifest means upgrade the CLI, a broken one means delete it
      // and recompile. A caller that cannot tell them apart can only offer one of those.
      await seedManifest(
        project,
        JSON.stringify({ ...SAMPLE, manifestVersion: COMPILED_MANIFEST_VERSION + 1 }),
      );
      const tooNew = await loadCompiledManifest(project.root);
      await seedManifest(project, "{ not json");
      const broken = await loadCompiledManifest(project.root);

      if (tooNew.status !== "failed" || broken.status !== "failed") {
        throw new Error("expected both to fail");
      }
      expect(tooNew.code).not.toBe(broken.code);
    });
  });

  describe("a manifest that cannot be read at all", () => {
    test("names the file it could not parse", async () => {
      const file = await seedManifest(project, "{ not json");

      const load = await loadCompiledManifest(project.root);

      if (load.status !== "failed") {
        throw new Error(`expected failed, got ${load.status}`);
      }
      expect(load.message).toContain(file);
    });

    test("names the file when it parses but is not a manifest", async () => {
      const file = await seedManifest(project, JSON.stringify({ manifestVersion: 1, files: "no" }));

      const load = await loadCompiledManifest(project.root);

      if (load.status !== "failed") {
        throw new Error(`expected failed, got ${load.status}`);
      }
      expect(load.message).toContain(file);
    });

    test("is never quietly replaced with an empty one", async () => {
      const file = await seedManifest(project, "{ not json");

      await loadCompiledManifest(project.root);

      expect(await fs.readFile(file, "utf8")).toBe("{ not json");
    });
  });

  describe("keeping nori's own state out of the user's repository", () => {
    test("ignores itself instead of asking the user to ignore it", async () => {
      await saveCompiledManifest(project.root, SAMPLE);

      expect(await fs.readFile(path.join(compiledStateDir(project.root), ".gitignore"), "utf8")).toBe(
        "*\n",
      );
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
