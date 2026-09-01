import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";
import * as tar from "tar";

import { verifyShasum, extractTarball } from "./archive.js";

// ---------------------------------------------------------------------------
// verifyShasum
// ---------------------------------------------------------------------------

describe("verifyShasum", () => {
  test("returns ok when shasum matches", () => {
    const buffer = Buffer.from("hello world");
    const expected = crypto.createHash("sha1").update(buffer).digest("hex");
    const result = verifyShasum(buffer, expected);
    expect(result).toEqual({ ok: true });
  });

  test("returns mismatch when shasum does not match", () => {
    const buffer = Buffer.from("hello world");
    const result = verifyShasum(buffer, "0000000000000000000000000000000000000000");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.expected).toBe("0000000000000000000000000000000000000000");
      expect(result.actual).not.toBe("0000000000000000000000000000000000000000");
    }
  });
});

// ---------------------------------------------------------------------------
// extractTarball
// ---------------------------------------------------------------------------

describe("extractTarball", () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "nori-archive-test-"));
  });

  afterEach(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  const makeTarball = async (
    files: Record<string, string>,
    prefix = "package",
  ): Promise<Buffer> => {
    const sourceDir = path.join(tmpDir, "tar-source", prefix);
    await fs.mkdir(sourceDir, { recursive: true });
    for (const [relative, contents] of Object.entries(files)) {
      const file = path.join(sourceDir, relative);
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, contents, "utf8");
    }

    const tarPath = path.join(tmpDir, "test.tgz");
    await tar.create({ gzip: true, file: tarPath, cwd: path.join(tmpDir, "tar-source") }, [prefix]);
    return fs.readFile(tarPath);
  };

  test("extracts files from a gzipped tarball", async () => {
    const tarball = await makeTarball({
      "nori.json": '{"name":"my-skillset","version":"1.0.0","type":"skillset"}',
      "AGENTS.md": "# instructions\n",
    });
    const dest = path.join(tmpDir, "output");
    await extractTarball(tarball, dest);

    const manifest = await fs.readFile(path.join(dest, "nori.json"), "utf8");
    expect(JSON.parse(manifest)).toEqual({
      name: "my-skillset",
      version: "1.0.0",
      type: "skillset",
    });
    const instructions = await fs.readFile(path.join(dest, "AGENTS.md"), "utf8");
    expect(instructions).toBe("# instructions\n");
  });

  test("strips the top-level directory prefix from the tarball", async () => {
    const tarball = await makeTarball({
      "nori.json": '{"name":"test","version":"1.0.0","type":"skillset"}',
    });
    const dest = path.join(tmpDir, "stripped");
    await extractTarball(tarball, dest);

    const exists = await fs
      .access(path.join(dest, "nori.json"))
      .then(() => true)
      .catch(() => false);
    expect(exists).toBe(true);

    const packageSubdir = await fs
      .access(path.join(dest, "package"))
      .then(() => true)
      .catch(() => false);
    expect(packageSubdir).toBe(false);
  });

  test("extracts nested directories", async () => {
    const tarball = await makeTarball({
      "nori.json": '{"name":"nested","version":"1.0.0","type":"skillset"}',
      "skills/my-skill/SKILL.md": "skill content\n",
      "subagents/my-agent/SUBAGENT.md": "agent content\n",
    });
    const dest = path.join(tmpDir, "nested");
    await extractTarball(tarball, dest);

    const skill = await fs.readFile(path.join(dest, "skills/my-skill/SKILL.md"), "utf8");
    expect(skill).toBe("skill content\n");
    const agent = await fs.readFile(path.join(dest, "subagents/my-agent/SUBAGENT.md"), "utf8");
    expect(agent).toBe("agent content\n");
  });

  test("creates the destination directory if it does not exist", async () => {
    const tarball = await makeTarball({
      "nori.json": '{"name":"test","version":"1.0.0","type":"skillset"}',
    });
    const dest = path.join(tmpDir, "deep", "path", "output");
    await extractTarball(tarball, dest);

    const exists = await fs
      .access(path.join(dest, "nori.json"))
      .then(() => true)
      .catch(() => false);
    expect(exists).toBe(true);
  });
});
