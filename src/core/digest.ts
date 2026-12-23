/**
 * How nori-skillsets decides whether what is on disk is still what nori-skillsets wrote.
 *
 * Spec §6.4's drift check has two readers — the writer, which refuses to clobber an edited file,
 * and the inspection verbs, which report the same thing without touching anything. Two modules
 * answering that question independently is the failure this one exists to prevent: an inspection
 * that disagrees with the compiler is worse than no inspection at all, because it is believed.
 */

import crypto from "node:crypto";
import fs from "node:fs/promises";

const CR = 0x0d;
const LF = 0x0a;

/**
 * Collapses CRLF to LF without decoding, so that only line endings are normalised.
 *
 * Decoding to a string first would turn invalid UTF-8 in a file the user damaged into U+FFFD,
 * which re-encodes to different bytes — so the file would hash as unmodified precisely when
 * something had gone wrong with it.
 */
const withUnixEndings = (bytes: Buffer): Buffer => {
  const out = Buffer.allocUnsafe(bytes.length);
  let length = 0;
  for (let index = 0; index < bytes.length; index += 1) {
    if (bytes[index] === CR && bytes[index + 1] === LF) {
      continue;
    }
    out[length] = bytes[index] as number;
    length += 1;
  }
  return out.subarray(0, length);
};

/**
 * sha256, not md5.
 *
 * The usual "md5 is fine for non-adversarial change detection" argument does not apply: the
 * protected files *are* the agent's instructions, so this check is a prompt-injection boundary and
 * md5 chosen-prefix collisions are practical.
 *
 * Line endings are normalised first because `core.autocrlf` and a Windows checkout both rewrite
 * files nobody touched, and reporting that as an edit refuses to compile for a change the user did
 * not make. This is a text-only rule: binary files are hashed by {@link hashRaw} instead.
 */
export const hashBytes = (bytes: Buffer): string =>
  crypto.createHash("sha256").update(withUnixEndings(bytes)).digest("hex");

export const hashText = (text: string): string => hashBytes(Buffer.from(text, "utf8"));

/**
 * sha256 of the exact bytes, for binary files. Line-ending normalisation would make a PNG damaged
 * by a CRLF conversion — the corruption its signature exists to detect — hash as unmodified.
 */
export const hashRaw = (bytes: Buffer): string =>
  crypto.createHash("sha256").update(bytes).digest("hex");

/** The digest a recorded file is compared by: raw bytes for a binary record, text otherwise. */
export const hashRecorded = (bytes: Buffer, binary: boolean | undefined): string =>
  binary === true ? hashRaw(bytes) : hashBytes(bytes);

export type DiskRead = { kind: "absent" } | { kind: "file"; bytes: Buffer } | { kind: "directory" };

/**
 * Reads a path, separating "nothing there" from "something that is not a file".
 *
 * `ENOTDIR` counts as absent: it means a component of the path is a file, so nothing can be at the
 * path itself. Any other error is left to bubble, because it is not a case this can act on.
 */
export const readPath = async (file: string): Promise<DiskRead> => {
  try {
    return { kind: "file", bytes: await fs.readFile(file) };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") {
      return { kind: "absent" };
    }
    if (code === "EISDIR") {
      return { kind: "directory" };
    }
    throw err;
  }
};
