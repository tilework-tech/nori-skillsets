/**
 * A minimal reader for the gzipped tarballs the v1 registrar serves.
 *
 * Only regular files are kept. Symlinks, hard links, devices and paths that would leave the
 * archive's root are skipped and reported, never followed, so a hostile archive cannot make the
 * migration read or write outside the unit it describes.
 */

import { gunzipSync } from "node:zlib";

export type TarSkip = { path: string; reason: string };

export type TarContents = {
  /** Archive-relative path to file bytes, with any shared `package/` prefix removed. */
  files: Map<string, Buffer>;
  skipped: Array<TarSkip>;
};

const BLOCK = 512;

/**
 * File bytes that carried an executable bit in their archive (or on disk). Tracked by identity so
 * the mode follows the bytes through conversion, which moves files between paths.
 */
const EXECUTABLE = new WeakSet<Buffer>();

export const isExecutable = (bytes: Buffer): boolean => EXECUTABLE.has(bytes);

export const markExecutable = (bytes: Buffer): Buffer => {
  EXECUTABLE.add(bytes);
  return bytes;
};

const field = (block: Buffer, start: number, length: number): string => {
  const raw = block.subarray(start, start + length);
  const end = raw.indexOf(0);
  return raw.subarray(0, end < 0 ? raw.length : end).toString("utf8");
};

const octal = (block: Buffer, start: number, length: number): number => {
  const value = field(block, start, length).trim();
  return value === "" ? 0 : parseInt(value, 8);
};

/** PAX extended header records: `<length> <key>=<value>\n`. */
const paxRecords = (bytes: Buffer): Map<string, string> => {
  const records = new Map<string, string>();
  let offset = 0;
  while (offset < bytes.length) {
    const space = bytes.indexOf(0x20, offset);
    if (space < 0) break;
    const length = parseInt(bytes.subarray(offset, space).toString("ascii"), 10);
    if (!Number.isFinite(length) || length <= 0) break;
    const record = bytes.subarray(space + 1, offset + length - 1).toString("utf8");
    const equals = record.indexOf("=");
    if (equals > 0) records.set(record.slice(0, equals), record.slice(equals + 1));
    offset += length;
  }
  return records;
};

/** A normalised relative path, or null when the name is absolute or climbs out of the root. */
const safePath = (name: string): string | null => {
  if (name.startsWith("/") || /^[A-Za-z]:/.test(name) || name.includes("\\")) return null;
  const parts = name.split("/").filter((part) => part !== "" && part !== ".");
  if (parts.length === 0 || parts.some((part) => part === "..")) return null;
  return parts.join("/");
};

const isZeroBlock = (block: Buffer): boolean => block.every((byte) => byte === 0);

export const readTarGz = (archive: Buffer): TarContents => {
  let tar: Buffer;
  try {
    tar = gunzipSync(archive);
  } catch (error) {
    throw new Error(`not a gzip archive: ${(error as Error).message}`, { cause: error });
  }

  const files = new Map<string, Buffer>();
  const skipped: Array<TarSkip> = [];
  let offset = 0;
  let pending: Map<string, string> | undefined;
  let longName: string | undefined;

  while (offset + BLOCK <= tar.length) {
    const block = tar.subarray(offset, offset + BLOCK);
    if (isZeroBlock(block)) break;
    if (field(block, 257, 5) !== "ustar" && field(block, 257, 6).trim() !== "ustar") {
      throw new Error(`not a tar archive: no ustar header at byte ${offset}`);
    }
    const size = octal(block, 124, 12);
    const type = field(block, 156, 1) || "0";
    const prefix = field(block, 345, 155);
    const body = tar.subarray(offset + BLOCK, offset + BLOCK + size);
    offset += BLOCK + Math.ceil(size / BLOCK) * BLOCK;

    if (type === "x") {
      pending = paxRecords(body);
      continue;
    }
    if (type === "g") continue;
    if (type === "L") {
      longName = field(body, 0, body.length);
      continue;
    }

    const name =
      pending?.get("path") ??
      longName ??
      (prefix ? `${prefix}/${field(block, 0, 100)}` : field(block, 0, 100));
    pending = undefined;
    longName = undefined;

    if (type === "5") continue;
    if (type !== "0" && type !== "7") {
      skipped.push({
        path: name,
        reason: type === "2" || type === "1" ? "links are not followed" : "not a regular file",
      });
      continue;
    }
    const relative = safePath(name);
    if (relative === null) {
      skipped.push({ path: name, reason: "the path leaves the archive" });
      continue;
    }
    const bytes = Buffer.from(body);
    if ((octal(block, 100, 8) & 0o111) !== 0) markExecutable(bytes);
    files.set(relative, bytes);
  }

  // npm-style archives wrap everything in `package/`; v1 tarballs normally do not.
  const names = [...files.keys()];
  if (names.length > 0 && names.every((name) => name.startsWith("package/"))) {
    return {
      files: new Map([...files].map(([name, bytes]) => [name.slice("package/".length), bytes])),
      skipped,
    };
  }
  return { files, skipped };
};
