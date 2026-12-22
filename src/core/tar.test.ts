import { gzipSync } from "node:zlib";

import { describe, expect, test } from "vitest";

import { makeTarGz } from "../testing/tarball.js";
import { isExecutable, readTarGz } from "./tar.js";

const text = (files: Map<string, Buffer>): Record<string, string> =>
  Object.fromEntries([...files].map(([name, bytes]) => [name, bytes.toString("utf8")]));

describe("readTarGz", () => {
  test("reads regular files, keeping bytes and nested paths", () => {
    const binary = Buffer.from([0, 1, 2, 255]);
    const result = readTarGz(
      makeTarGz([
        { path: "skills", directory: true },
        { path: "nori.json", contents: '{"name":"a"}' },
        { path: "skills/b/SKILL.md", contents: "# b\n" },
        { path: "assets/logo.png", contents: binary },
      ]),
    );
    expect(text(result.files)).toMatchObject({
      "nori.json": '{"name":"a"}',
      "skills/b/SKILL.md": "# b\n",
    });
    expect(result.files.get("assets/logo.png")).toEqual(binary);
    expect(result.skipped).toEqual([]);
  });

  test("remembers which files were executable", () => {
    const result = readTarGz(
      makeTarGz([
        { path: "run.sh", contents: "#!/bin/sh\n", mode: 0o755 },
        { path: "SKILL.md", contents: "x" },
      ]),
    );
    expect(isExecutable(result.files.get("run.sh") as Buffer)).toBe(true);
    expect(isExecutable(result.files.get("SKILL.md") as Buffer)).toBe(false);
  });

  test("strips an npm-style package/ prefix only when every entry carries it", () => {
    const result = readTarGz(
      makeTarGz([
        { path: "package/nori.json", contents: "{}" },
        { path: "package/SKILL.md", contents: "x" },
      ]),
    );
    expect([...result.files.keys()].sort()).toEqual(["SKILL.md", "nori.json"]);
  });

  test("reads long names from PAX headers", () => {
    const long = `skills/${"a".repeat(120)}/SKILL.md`;
    const result = readTarGz(makeTarGz([{ path: long, contents: "x" }]));
    expect([...result.files.keys()]).toEqual([long]);
  });

  test("skips symlinks and paths that escape the archive, and says so", () => {
    const result = readTarGz(
      makeTarGz([
        { path: "SKILL.md", contents: "x" },
        { path: "link", symlink: "/etc/passwd" },
        { path: "../escape.md", contents: "x" },
        { path: "/abs.md", contents: "x" },
      ]),
    );
    expect([...result.files.keys()]).toEqual(["SKILL.md"]);
    expect(result.skipped.map((entry) => entry.path)).toEqual(["link", "../escape.md", "/abs.md"]);
  });

  test("refuses input that is not a gzipped tar", () => {
    expect(() => readTarGz(Buffer.from("not gzip"))).toThrow(/gzip/);
    expect(() => readTarGz(gzipSync(Buffer.from("x".repeat(600))))).toThrow(/tar/);
  });
});
