/**
 * The block nori-skillsets keeps in a project's own `.gitignore`, per spec §6.3.
 *
 * Compiled output differs per user and per task, so it is not committed — and expecting every user
 * to work that out for themselves is a bad first run. This is the only thing nori-skillsets writes into a
 * file the user has *committed*, which is why the rules below are narrow.
 */

import fs from "node:fs/promises";
import path from "node:path";

import { parseBlocks } from "./blocks.js";

/**
 * The one block name that is not a layer name.
 *
 * The entries are sorted across the whole compile rather than grouped per layer, because the layer
 * stack is ordered and reordering it would otherwise move whole regions around inside a file the
 * user reviews and commits. No collision with a real layer is reachable: layers only ever write
 * blocks into an instruction file.
 */
export const GITIGNORE_BLOCK_NAME = "compiled-output";

/** Characters git reads as a pattern rather than as part of a name. */
const GLOB_CHARACTERS = new Set(["\\", "*", "?", "["]);

/**
 * One path, as an entry that names that file and nothing else.
 *
 * Anchored with a leading slash, because an unanchored pattern matches at any depth and would also
 * describe a namesake in a subdirectory the user does track. Glob characters are quoted because
 * git would otherwise read them: verified against git 2.43.0, an entry of `/d/a[1].md` leaves
 * `d/a[1].md` tracked and silently ignores `d/a1.md` instead — wrong in both directions at once.
 * A trailing space is quoted because git strips one that is not.
 */
const entryFor = (relative: string): string => {
  let out = "/";
  for (const character of relative) {
    out += GLOB_CHARACTERS.has(character) ? `\\${character}` : character;
  }
  return out.endsWith(" ") ? `${out.slice(0, -1)}\\ ` : out;
};

/**
 * The path an entry names, undoing `entryFor`.
 *
 * Kept next to its inverse because the two have to agree exactly: this is what tells `init` which
 * files in a folder are nori-skillsets' own output when the compiled manifest is gone — a fresh clone of a
 * repository where somebody force-added the compiled files — and a decoder that disagreed with the
 * encoder would let nori-skillsets adopt its own output back into a new skillset.
 */
const decodeEntry = (entry: string): string => {
  const anchored = entry.startsWith("/") ? entry.slice(1) : entry;
  let out = "";
  for (let index = 0; index < anchored.length; index += 1) {
    const character = anchored[index] as string;
    if (character === "\\" && index + 1 < anchored.length) {
      index += 1;
      out += anchored[index] as string;
      continue;
    }
    out += character;
  }
  return out;
};

/**
 * The paths nori-skillsets' block in a `.gitignore` names, or none when there is no readable block.
 *
 * Advisory, so every failure is silence rather than an error: this answers "what did nori-skillsets own here
 * last time" for a folder whose state directory has been removed, and a hand edit that breaks the
 * sentinels must not be able to stop a command that never needed the answer to be complete.
 */
export const ownedFromGitignore = (text: string): Set<string> => {
  const parsed = parseBlocks(text, "hash", ".gitignore");
  if (!parsed.ok) {
    return new Set();
  }
  const block = parsed.blocks.find((one) => one.name === GITIGNORE_BLOCK_NAME);
  if (block === undefined) {
    return new Set();
  }
  return new Set(
    block.body
      .split("\n")
      .filter((line) => line.trim().length > 0)
      .map(decodeEntry),
  );
};

/**
 * The body of the ignore block for the paths nori-skillsets owns outright.
 *
 * Never a directory pattern. git cannot re-include anything beneath an excluded directory — "any
 * patterns on contained files have no effect, no matter where they are defined" — so `/.claude/`
 * or `/.claude/skills/` would make a skill the user wrote by hand permanently uncommittable, which
 * is the loss spec §6.3 exists to prevent, reached by a different route. The v1 client's own
 * `.gitignore` carries exactly that dead negation today.
 *
 * Sorted, so that reordering the layer stack does not churn the file.
 */
export const gitignoreBlockBody = (paths: ReadonlyArray<string>): string =>
  [...paths]
    .sort((left, right) => left.localeCompare(right))
    .map(entryFor)
    .join("\n");

/**
 * Whether this folder is inside a git working tree.
 *
 * A walk rather than `git rev-parse`, because this CLI runs no subprocesses and the answer decides
 * exactly one thing. The trap the walk usually gets wrong is that **`.git` is a file, not a
 * directory, in every linked worktree and every submodule** — it holds `gitdir: <path>` — so the
 * test is for an entry of any kind. Asking whether it is a directory would have quietly turned
 * this feature off for everyone working in a worktree.
 *
 * Not detected, and recorded rather than hidden: a `GIT_WORK_TREE` pointing at a directory with no
 * `.git` entry of its own.
 */
export const isInGitWorkTree = async (start: string): Promise<boolean> => {
  let dir = path.resolve(start);
  for (;;) {
    try {
      await fs.lstat(path.join(dir, ".git"));
      return true;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && code !== "ENOTDIR") {
        throw err;
      }
    }
    const parent = path.dirname(dir);
    if (parent === dir) {
      return false;
    }
    dir = parent;
  }
};
