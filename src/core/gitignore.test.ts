import fs from "node:fs/promises";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import {
  gitignoreBlockBody,
  isInGitWorkTree,
  ownedFromGitignore,
  GITIGNORE_BLOCK_NAME,
} from "./gitignore.js";
import { makeTmpProject, type TmpProject } from "../testing/tmpHome.js";

let project: TmpProject;

beforeEach(async () => {
  project = await makeTmpProject();
});

afterEach(async () => {
  await project.cleanup();
});

const lines = (paths: Array<string>): Array<string> => gitignoreBlockBody(paths).split("\n");

describe("turning the paths nori-skillsets owns into ignore entries", () => {
  test("anchors each entry so it names that one file and not a namesake elsewhere", () => {
    // Without the leading slash the pattern matches at any depth, so a compiled
    // `.claude/skills/plan/SKILL.md` would also describe a hand-written file of the same name in a
    // subproject the user does track.
    expect(lines([".claude/skills/plan/SKILL.md"])).toEqual(["/.claude/skills/plan/SKILL.md"]);
  });

  test("puts the entries in the same order however the paths arrive", () => {
    // The layer stack is ordered and reordering it must not churn a file the user reviews.
    const one = gitignoreBlockBody([".claude/skills/b/SKILL.md", ".claude/skills/a/SKILL.md"]);
    const other = gitignoreBlockBody([".claude/skills/a/SKILL.md", ".claude/skills/b/SKILL.md"]);

    expect(one).toBe(other);
    expect(lines([".claude/skills/b/SKILL.md", ".claude/skills/a/SKILL.md"])).toEqual([
      "/.claude/skills/a/SKILL.md",
      "/.claude/skills/b/SKILL.md",
    ]);
  });

  test("quotes a bracket, which git would otherwise read as a choice of characters", () => {
    // Verified against git 2.43.0: an entry of `/d/a[1].md` leaves `d/a[1].md` tracked and silently
    // ignores `d/a1.md` instead. Quoting the opening bracket fixes both halves of that, and the
    // closing one then needs no quoting because nothing is left for it to close.
    expect(lines([".claude/skills/a[1]/SKILL.md"])).toEqual(["/.claude/skills/a\\[1]/SKILL.md"]);
  });

  test.each([
    ["an asterisk", "star*skill", "/.claude/skills/star\\*skill/SKILL.md"],
    ["a question mark", "who?", "/.claude/skills/who\\?/SKILL.md"],
    ["a backslash", "back\\slash", "/.claude/skills/back\\\\slash/SKILL.md"],
  ])("quotes %s, which git would otherwise match as a pattern", (_label, unit, expected) => {
    expect(lines([`.claude/skills/${unit}/SKILL.md`])).toEqual([expected]);
  });

  test("quotes a trailing space, which git strips from an unquoted entry", () => {
    expect(lines([".claude/skills/plan/reading list "])).toEqual([
      "/.claude/skills/plan/reading list\\ ",
    ]);
  });

  test("leaves a space in the middle of a name alone, because git needs no help with it", () => {
    expect(lines([".claude/commands/say hello.md"])).toEqual(["/.claude/commands/say hello.md"]);
  });

  test("has nothing to say when nori-skillsets owns no files", () => {
    expect(gitignoreBlockBody([])).toBe("");
  });
});

describe("reading back the paths an ignore block names", () => {
  const wrap = (body: string): string =>
    `# BEGIN NORI MANAGED BLOCK: ${GITIGNORE_BLOCK_NAME}\n` +
    `${body}\n` +
    `# END NORI MANAGED BLOCK: ${GITIGNORE_BLOCK_NAME}\n`;

  test.each([
    [".claude/skills/plan/SKILL.md"],
    [".claude/commands/say hello.md"],
    [".claude/skills/a[1]/SKILL.md"],
    [".claude/skills/star*skill/SKILL.md"],
    [".claude/skills/who?/SKILL.md"],
    [".claude/skills/back\\slash/SKILL.md"],
    [".claude/skills/plan/reading list "],
  ])("gets %s back out of the block it was written into", (relative) => {
    // This is the only oracle left when somebody force-adds compiled output and then deletes
    // `.nori/`. A decoder that disagreed with the encoder would re-adopt nori-skillsets' own files.
    expect(ownedFromGitignore(wrap(gitignoreBlockBody([relative])))).toEqual(new Set([relative]));
  });

  test("reads every entry when the block names several", () => {
    const paths = [".claude/skills/a/SKILL.md", ".claude/agents/b.md"];

    expect(ownedFromGitignore(wrap(gitignoreBlockBody(paths)))).toEqual(new Set(paths));
  });

  test("ignores the user's own rules, which sit outside the block", () => {
    const text = `node_modules/\n*.log\n\n${wrap(gitignoreBlockBody([".claude/skills/a/SKILL.md"]))}`;

    expect(ownedFromGitignore(text)).toEqual(new Set([".claude/skills/a/SKILL.md"]));
  });

  test("claims nothing rather than throwing when the sentinels are broken", () => {
    // An advisory oracle must not be able to stop a command. Refusing to adopt because somebody
    // hand-edited their own `.gitignore` would be the tail wagging the dog.
    const text = `# BEGIN NORI MANAGED BLOCK: ${GITIGNORE_BLOCK_NAME}\n/.claude/skills/a/SKILL.md\n`;

    expect(ownedFromGitignore(text)).toEqual(new Set());
  });
});

describe("deciding whether a folder is under git", () => {
  test("says no for a folder with no repository above it", async () => {
    // Assumes the system temp directory is not itself inside a checkout, which is also what every
    // other test in this suite relies on for isolation.
    expect(await isInGitWorkTree(project.root)).toBe(false);
  });

  test("says yes when the folder holds a .git directory", async () => {
    await fs.mkdir(path.join(project.root, ".git"));

    expect(await isInGitWorkTree(project.root)).toBe(true);
  });

  test("says yes when .git is a file, as it is in every linked worktree and submodule", async () => {
    // A linked worktree's `.git` is a text file holding `gitdir: <path>`. A check that asked whether
    // it was a directory would turn the ignore block off for everyone working in a worktree.
    await fs.writeFile(
      path.join(project.root, ".git"),
      "gitdir: /somewhere/.git/worktrees/branch\n",
      "utf8",
    );

    expect(await isInGitWorkTree(project.root)).toBe(true);
  });

  test("says yes from a folder nested below the one holding the repository", async () => {
    await fs.mkdir(path.join(project.root, ".git"));
    const nested = path.join(project.root, "packages", "app");
    await fs.mkdir(nested, { recursive: true });

    expect(await isInGitWorkTree(nested)).toBe(true);
  });
});
