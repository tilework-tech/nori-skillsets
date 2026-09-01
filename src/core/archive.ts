import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import * as tar from "tar";

export type VerifyResult = { ok: true } | { ok: false; expected: string; actual: string };

export const verifyShasum = (buffer: Buffer, expected: string): VerifyResult => {
  const actual = crypto.createHash("sha1").update(buffer).digest("hex");
  if (actual === expected) {
    return { ok: true };
  }
  return { ok: false, expected, actual };
};

export const extractTarball = async (buffer: Buffer, destination: string): Promise<void> => {
  await fs.mkdir(destination, { recursive: true });

  const tmpFile = path.join(
    os.tmpdir(),
    `.nori-tarball-${process.pid}-${crypto.randomBytes(6).toString("hex")}.tgz`,
  );
  try {
    await fs.writeFile(tmpFile, buffer);
    await tar.extract({ file: tmpFile, cwd: destination, strip: 1 });
  } finally {
    await fs.rm(tmpFile, { force: true });
  }
};
