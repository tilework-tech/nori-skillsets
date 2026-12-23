/**
 * Reading every file under a directory that nori-skillsets can carry through a compile.
 *
 * Two callers need this rule and it must be the same rule for both: the cache reader, which loads a
 * skillset nori-skillsets downloaded or scaffolded, and the adopter, which loads agent configuration a person
 * wrote by hand. If those two disagreed about what a unit contains, a folder would compile into
 * something other than what it was adopted from, and the difference would surface as a refusal on
 * the user's own file rather than as an error anywhere near the cause.
 *
 * Everything that is not a plain, decodable text file is dropped **and named**. Silently is the
 * wrong way to drop it: this is content somebody put there for an agent to read. The one exception
 * is a caller that asks to keep binary files (`keepBinary`), which receives their bytes as base64
 * so they can travel through JSON snapshots and be written back byte for byte.
 */

import fs from "node:fs/promises";
import path from "node:path";

/**
 * A file's contents: decoded text, or with `encoding: "base64"` the exact bytes of a file that is
 * not text. Binary contents are never template-expanded or otherwise read as text.
 */
export type TextFile = { relative: string; contents: string; encoding?: "base64" };

export type ReadTextTreeOptions = {
  dir: string;
  /** How the directory is named in a problem, so a message points at somewhere the reader knows. */
  label: string;
  /** Appended to, never replaced, so one walk's degradations join the caller's running list. */
  problems: Array<string>;
  /** Files to leave out with no word said, by their path relative to `dir`. */
  accept?: (relative: string) => boolean;
  /** Files that may be kept as base64 bytes when they are not text, rather than dropped. */
  keepBinary?: (relative: string) => boolean;
};

const readBytes = async (file: string): Promise<Buffer | undefined> => {
  try {
    return await fs.readFile(file);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR" || code === "EISDIR") {
      return undefined;
    }
    throw err;
  }
};

/**
 * Every text file under `dir`, as paths relative to it with forward slashes, sorted.
 *
 * A directory that is not there is empty rather than an error, because every caller is asking
 * "what is in here, if anything".
 */
export const readTextTree = async (options: ReadTextTreeOptions): Promise<Array<TextFile>> => {
  const { dir, label, problems } = options;
  const accept = options.accept ?? (() => true);

  const entries = await fs
    .readdir(dir, { recursive: true, withFileTypes: true })
    .catch((err: NodeJS.ErrnoException) => {
      if (err.code === "ENOENT" || err.code === "ENOTDIR") {
        return [];
      }
      throw err;
    });

  const files: Array<TextFile> = [];
  for (const entry of entries) {
    // Node 20.10 exposes the parent directory as `path`.
    const absolute = path.join(entry.parentPath ?? entry.path, entry.name);
    const relative = path.relative(dir, absolute).split(path.sep).join("/");
    if (!accept(relative)) {
      continue;
    }
    // Node's recursive readdir does not follow directory symlinks, so a link inside a unit cannot
    // pull an unrelated tree in. That is the posture to keep; naming what was skipped is what
    // stops it being a silent loss.
    if (entry.isSymbolicLink()) {
      problems.push(
        `${label}/${relative} is a symlink, which nori-skillsets does not follow, so it was skipped`,
      );
      continue;
    }
    if (!entry.isFile()) {
      continue;
    }
    const bytes = await readBytes(absolute);
    if (bytes === undefined) {
      continue;
    }
    const contents = bytes.toString("utf8");
    // Decoding arbitrary bytes as text would replace every invalid sequence with U+FFFD and write
    // a corrupt file that still looks installed, so a non-text file is either kept as exact bytes
    // or dropped and named.
    if (!Buffer.from(contents, "utf8").equals(bytes)) {
      if (options.keepBinary?.(relative) === true) {
        files.push({ relative, contents: bytes.toString("base64"), encoding: "base64" });
        continue;
      }
      problems.push(
        `${label}/${relative} is not text, which nori-skillsets cannot compile, so it was skipped`,
      );
      continue;
    }
    files.push({ relative, contents });
  }

  return files.sort((left, right) => left.relative.localeCompare(right.relative));
};
