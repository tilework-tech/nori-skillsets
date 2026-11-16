import { execFile } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { describe, expect, test } from "vitest";

import { packageVersion } from "../core/pkg.js";

const execFileAsync = promisify(execFile);

const checker = path.join(
  fileURLToPath(new URL("../../scripts/", import.meta.url)),
  "check-release-tag.sh",
);

const check = async (tag: string): Promise<{ code: number; stderr: string }> => {
  try {
    await execFileAsync("/bin/sh", [checker, tag]);
    return { code: 0, stderr: "" };
  } catch (error) {
    const failed = error as { code: number; stderr: string };
    return { code: failed.code, stderr: failed.stderr };
  }
};

describe("check-release-tag.sh", () => {
  test("accepts the tag that names the package version", async () => {
    expect(await check(`v${packageVersion()}`)).toEqual({ code: 0, stderr: "" });
  });

  test("refuses a tag for another version, naming both versions", async () => {
    const { code, stderr } = await check("v999.0.0");

    expect(code).toBe(1);
    expect(stderr).toContain("v999.0.0");
    expect(stderr).toContain(packageVersion());
  });

  test("refuses a tag without the v prefix", async () => {
    expect((await check(packageVersion())).code).toBe(1);
  });
});
