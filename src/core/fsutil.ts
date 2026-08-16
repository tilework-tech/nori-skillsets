import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

export type JsonReadResult =
  | { status: "ok"; value: unknown }
  | { status: "absent" }
  | { status: "unreadable"; message: string }
  | { status: "unparseable"; message: string };

/**
 * Writes JSON by rendering to a sibling temp file and renaming over the target.
 *
 * The temp file must share a directory with the target so the rename stays within one filesystem,
 * and the contents are flushed before the rename so a crash cannot leave a correctly-named but
 * truncated file.
 */
export const writeJsonAtomic = async (file: string, value: unknown): Promise<void> => {
  const data = `${JSON.stringify(value, null, 2)}\n`;
  const tmp = path.join(
    path.dirname(file),
    `.${path.basename(file)}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`,
  );

  try {
    await fs.writeFile(tmp, data, { encoding: "utf8", flush: true });
    await fs.rename(tmp, file);
  } catch (err) {
    await fs.rm(tmp, { force: true });
    throw err;
  }
};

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
