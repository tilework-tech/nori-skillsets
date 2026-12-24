import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

export type JsonReadResult =
  | { status: "ok"; value: unknown }
  | { status: "absent" }
  | { status: "unreadable"; message: string }
  | { status: "unparseable"; message: string };

/** Well past any real configuration, and low enough that a circular link is caught rather than followed. */
const MAX_SYMLINK_HOPS = 32;

/**
 * Follows a symlink to the file it names, so a rename replaces the content rather than the link.
 *
 * Keeping dotfiles in a repository and symlinking them into place is common, and an atomic write
 * that renames over the link would silently detach it — the user would keep editing a file nothing
 * reads any more.
 *
 * The chain is walked one link at a time rather than resolved with `realpath`, because a link may
 * legitimately name a file that does not exist yet and `realpath` fails outright on that. Walking
 * also means a link *part way* along a chain is never mistaken for the end of it.
 */
const writeTarget = async (destination: string): Promise<string> => {
  let current = destination;
  for (let hop = 0; hop < MAX_SYMLINK_HOPS; hop += 1) {
    const entry = await fs.lstat(current).catch(() => undefined);
    if (entry?.isSymbolicLink() !== true) {
      return current;
    }
    current = path.resolve(path.dirname(current), await fs.readlink(current));
  }
  throw new Error(
    `refusing to write ${destination}: it leads through more than ${MAX_SYMLINK_HOPS} symlinks, ` +
      "so the chain is either circular or too deep to follow",
  );
};

/**
 * Writes text by rendering to a sibling temp file and renaming over the target.
 *
 * The temp file must share a directory with the target so the rename stays within one filesystem,
 * and the contents are flushed before the rename so a crash cannot leave a correctly-named but
 * truncated file. Because every individual write is all-or-nothing, a crash part way through a set
 * of files leaves each one either entirely old or entirely new, which is what makes a journal
 * unnecessary.
 *
 * The async `writeFile` is deliberate: the sync one silently drops `flush` when handed a string,
 * on every Node since 20.11 (nodejs/node#60552).
 */
export const writeTextAtomic = (destination: string, contents: string): Promise<void> =>
  writeFileAtomic(destination, contents);

/**
 * {@link writeTextAtomic} for exact bytes as well as text. An executable file is created as Git
 * creates one: everybody the umask lets read it may run it.
 */
export const writeFileAtomic = async (
  destination: string,
  contents: string | Buffer,
  executable = false,
): Promise<void> => {
  const file = await writeTarget(destination);
  const tmp = path.join(
    path.dirname(file),
    `.${path.basename(file)}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`,
  );

  try {
    await fs.writeFile(tmp, contents, {
      ...(typeof contents === "string" ? { encoding: "utf8" } : {}),
      flush: true,
      mode: executable ? 0o777 : 0o666,
    });
    await fs.rename(tmp, file);
  } catch (err) {
    await fs.rm(tmp, { force: true });
    // The failure is reported against the path the caller asked for. A bare errno names the
    // randomly-suffixed temp file, which tells a reader nothing they can act on.
    throw new Error(`could not write ${destination}: ${(err as Error).message}`, { cause: err });
  }
};

export const writeJsonAtomic = async (destination: string, value: unknown): Promise<void> =>
  writeTextAtomic(destination, `${JSON.stringify(value, null, 2)}\n`);

/**
 * Reads a JSON file, distinguishing the three ways it can fail to produce a value.
 *
 * Callers scanning a directory need "not there", "there but unopenable" and "there but malformed"
 * to be separate outcomes: the first is normal, and the other two are reportable problems that
 * must not abort the scan.
 */
export const readJsonFile = async (file: string): Promise<JsonReadResult> => {
  let text: string;
  try {
    text = await fs.readFile(file, "utf8");
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT") {
      return { status: "absent" };
    }
    return {
      status: "unreadable",
      message: `${file} could not be read: ${(err as Error).message}`,
    };
  }

  try {
    return { status: "ok", value: JSON.parse(text) };
  } catch (err) {
    return {
      status: "unparseable",
      message: `${file} is not valid JSON: ${(err as Error).message}`,
    };
  }
};
