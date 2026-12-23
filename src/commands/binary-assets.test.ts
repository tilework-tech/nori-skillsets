import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import {
  makeGitRepository,
  tagRelease,
  writeGitUnit,
  type GitRepository,
} from "../testing/gitRepository.js";
import { runCli } from "../testing/runCli.js";
import { makeTmpHome, makeTmpProject, type TmpHome, type TmpProject } from "../testing/tmpHome.js";

/**
 * A PNG-like payload that is not valid UTF-8 and carries what would be damaged by any text
 * handling: the PNG signature's CRLF, a NUL, an invalid sequence, CRLF line endings and a
 * template marker the compiler expands in text files.
 */
const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff, 0xfe]),
  Buffer.from("\r\n{{skills_dir}} <required:claude>kept</required:claude>\r\n", "utf8"),
  crypto.randomBytes(4096),
]);
/** A ZIP-like payload, also not valid UTF-8, that must be written as an archive, never unpacked. */
const ZIP = Buffer.concat([
  Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0xff]),
  crypto.randomBytes(2048),
]);

const TARGETS = [
  { agent: "claude", skills: ".claude/skills" },
  { agent: "cursor", skills: ".cursor/skills" },
  { agent: "codex", skills: ".agents/skills" },
] as const;

const sha = (bytes: Buffer): string => crypto.createHash("sha256").update(bytes).digest("hex");

let repo: GitRepository;
let project: TmpProject;
let home: TmpHome;
beforeEach(async () => {
  repo = await makeGitRepository();
  project = await makeTmpProject();
  home = await makeTmpHome();
});
afterEach(async () => {
  await Promise.all([repo.cleanup(), project.cleanup(), home.cleanup()]);
});

const agentFlags = TARGETS.flatMap(({ agent }) => ["--agent", agent]);
const invoke = (args: string[]) =>
  runCli([...args, "--json"], { ...repo.env, ...home.env }, project.root);
const succeed = async (args: string[]) => {
  const result = await invoke(args);
  expect(result.exitCode, result.stdout + result.stderr).toBe(0);
  return JSON.parse(result.stdout).data as {
    written: string[];
    removed: string[];
    kept: Array<{ path: string }>;
    refusals: Array<{ path: string; code: string }>;
    notes?: string[];
  };
};
const output = (relative: string) => fs.readFile(path.join(project.root, relative));
const exists = (relative: string) =>
  fs.access(path.join(project.root, relative)).then(
    () => true,
    () => false,
  );

/** A skillset whose one skill ships a text entry, a binary image and a binary archive. */
const writeAlpha = async (
  png: Buffer = PNG,
  zip: Buffer = ZIP,
  version = "1.0.0",
): Promise<void> => {
  await writeGitUnit(repo, "skillsets/alpha", version, { contents: "alpha instructions\n" });
  const skill = path.join(repo.root, "skillsets/alpha/skills/emoji");
  await fs.mkdir(path.join(skill, "assets"), { recursive: true });
  await fs.mkdir(path.join(skill, "ref"), { recursive: true });
  await repo.write("skillsets/alpha/skills/emoji/SKILL.md", "Unzip from {{skills_dir}}/emoji\n");
  await fs.writeFile(path.join(skill, "assets/pack.zip"), zip);
  await fs.writeFile(path.join(skill, "ref/shot.png"), png);
};
const release = async (version: string): Promise<void> => {
  await repo.commit();
  await tagRelease(repo, "skillsets/alpha", version);
};
const select = () => succeed(["config", "set", "repository", "--value", repo.root]);

describe("binary files a skill ships", () => {
  test.each([
    ["a released tag", false],
    ["a local preview", true],
  ])("are written byte for byte from %s for every target", async (_, local) => {
    await writeAlpha();
    await release("1.0.0");
    await select();

    const result = await succeed(["layer", "alpha", ...agentFlags, ...(local ? ["--local"] : [])]);

    for (const { skills } of TARGETS) {
      expect(sha(await output(`${skills}/emoji/ref/shot.png`))).toBe(sha(PNG));
      expect(sha(await output(`${skills}/emoji/assets/pack.zip`))).toBe(sha(ZIP));
      expect((await output(`${skills}/emoji/SKILL.md`)).toString("utf8")).toBe(
        `Unzip from ${path.join(project.root, skills)}/emoji\n`,
      );
      // Written as the archive itself, never unpacked beside it.
      expect(await fs.readdir(path.join(project.root, skills, "emoji/assets"))).toEqual([
        "pack.zip",
      ]);
    }
    expect(JSON.stringify(result.notes ?? [])).not.toMatch(/not text/);
  });

  test("are replaced when a later release changes them, and removed with their layer", async () => {
    await writeAlpha();
    await release("1.0.0");
    await select();
    await succeed(["layer", "alpha", ...agentFlags]);

    const png2 = Buffer.concat([PNG.subarray(0, 16), crypto.randomBytes(512)]);
    await writeAlpha(png2, ZIP, "1.1.0");
    await release("1.1.0");
    const updated = await succeed(["layer"]);

    expect(updated.refusals).toEqual([]);
    for (const { skills } of TARGETS) {
      expect(sha(await output(`${skills}/emoji/ref/shot.png`))).toBe(sha(png2));
      expect(sha(await output(`${skills}/emoji/assets/pack.zip`))).toBe(sha(ZIP));
    }

    const removed = await succeed(["unlayer", "--all"]);
    expect(removed.kept).toEqual([]);
    for (const { skills } of TARGETS) {
      expect(await exists(`${skills}/emoji/ref/shot.png`)).toBe(false);
      expect(await exists(`${skills}/emoji/assets/pack.zip`)).toBe(false);
    }
  });

  test("survive removing a different layer, which recompiles from saved sources offline", async () => {
    await writeAlpha();
    await release("1.0.0");
    await writeGitUnit(repo, "skillsets/beta", "1.0.0");
    await repo.commit();
    await tagRelease(repo, "skillsets/beta", "1.0.0");
    await select();
    await succeed(["layer", "alpha", ...agentFlags]);
    await succeed(["layer", "beta"]);
    await fs.rm(repo.root, { recursive: true, force: true });

    const result = await succeed(["unlayer", "beta"]);

    expect(result.refusals).toEqual([]);
    for (const { skills } of TARGETS) {
      expect(sha(await output(`${skills}/emoji/ref/shot.png`))).toBe(sha(PNG));
      expect(sha(await output(`${skills}/emoji/assets/pack.zip`))).toBe(sha(ZIP));
    }
  });

  test("are not overwritten or deleted once somebody has changed them, even only their line endings", async () => {
    await writeAlpha();
    await release("1.0.0");
    await select();
    await succeed(["layer", "alpha", "--agent", "claude"]);
    // The damage a CRLF-to-LF conversion does to a PNG: its signature exists to detect exactly this.
    const damaged = Buffer.from(PNG.toString("latin1").replaceAll("\r\n", "\n"), "latin1");
    await fs.writeFile(path.join(project.root, ".claude/skills/emoji/ref/shot.png"), damaged);

    const png2 = Buffer.concat([PNG.subarray(0, 16), crypto.randomBytes(512)]);
    await writeAlpha(png2, ZIP, "1.1.0");
    await release("1.1.0");
    const updated = await succeed(["layer"]);
    expect(updated.refusals).toContainEqual(
      expect.objectContaining({ path: ".claude/skills/emoji/ref/shot.png", code: "PATH_MODIFIED" }),
    );
    expect(sha(await output(".claude/skills/emoji/ref/shot.png"))).toBe(sha(damaged));

    const status = await invoke(["status", "--path", ".claude/skills/emoji/ref/shot.png"]);
    expect(JSON.parse(status.stdout).data.owners).toContainEqual(
      expect.objectContaining({ state: "edited" }),
    );

    const removed = await succeed(["unlayer", "--all"]);
    expect(removed.kept.map((one) => one.path)).toContain(".claude/skills/emoji/ref/shot.png");
    expect(sha(await output(".claude/skills/emoji/ref/shot.png"))).toBe(sha(damaged));
    expect(await exists(".claude/skills/emoji/assets/pack.zip")).toBe(false);
  });

  test("leave a project readable only by a version that can write them back", async () => {
    await writeAlpha();
    await release("1.0.0");
    await select();
    await succeed(["layer", "alpha", "--agent", "claude"]);

    const manifest = JSON.parse(
      await fs.readFile(path.join(project.root, ".nori/manifest.json"), "utf8"),
    ) as { manifestVersion: number };

    // An older client reads saved binaries as text and would overwrite them with that text, so it
    // must refuse the folder as too new rather than read it.
    expect(manifest.manifestVersion).toBeGreaterThan(3);
  });

  test("leave a text-only project readable by the previous version", async () => {
    await writeGitUnit(repo, "skillsets/plain", "1.0.0");
    await repo.write("skillsets/plain/skills/note/SKILL.md", "just text\n");
    await repo.commit();
    await tagRelease(repo, "skillsets/plain", "1.0.0");
    await select();
    await succeed(["layer", "plain", "--agent", "claude"]);

    const manifest = JSON.parse(
      await fs.readFile(path.join(project.root, ".nori/manifest.json"), "utf8"),
    ) as { manifestVersion: number };

    expect(manifest.manifestVersion).toBe(3);
  });

  test("do not make a binary skill entry file compile", async () => {
    await writeGitUnit(repo, "skillsets/broken", "1.0.0");
    await fs.mkdir(path.join(repo.root, "skillsets/broken/skills/bad"), { recursive: true });
    await fs.writeFile(path.join(repo.root, "skillsets/broken/skills/bad/SKILL.md"), PNG);
    await repo.commit();
    await tagRelease(repo, "skillsets/broken", "1.0.0");
    await select();

    await succeed(["layer", "broken", "--agent", "claude"]);

    expect(await exists(".claude/skills/bad/SKILL.md")).toBe(false);
  });
});
