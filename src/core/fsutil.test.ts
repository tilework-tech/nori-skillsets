import fs from "node:fs/promises";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { readJsonFile, writeJsonAtomic } from "./fsutil.js";
import { makeTmpHome, permissionsApply, readdirSorted, type TmpHome } from "../testing/tmpHome.js";

describe("writeJsonAtomic", () => {
  let tmp: TmpHome;

  beforeEach(async () => {
    tmp = await makeTmpHome();
  });

  afterEach(async () => {
    await tmp.cleanup();
  });

  test("writes a file that reads back as the same value", async () => {
    const file = path.join(tmp.home, "unit.json");

    await writeJsonAtomic(file, { name: "foo", nested: { list: [1, 2, 3] } });

    expect(JSON.parse(await fs.readFile(file, "utf8"))).toEqual({
      name: "foo",
      nested: { list: [1, 2, 3] },
    });
  });

  test("replaces the target file rather than rewriting it in place", async () => {
    // Swapping a freshly written file into position is what makes a partial write unobservable.
    // An in-place rewrite keeps the same inode; a rename installs a new one, so the inode is the
    // observable signature of the mechanism, and it distinguishes this from a plain writeFile.
    const file = path.join(tmp.home, "unit.json");
    await writeJsonAtomic(file, { a: 1 });
    const before = await fs.stat(file);

    await writeJsonAtomic(file, { a: 2 });

    expect((await fs.stat(file)).ino).not.toBe(before.ino);
  });

  test("replaces existing contents completely rather than merging or appending", async () => {
    const file = path.join(tmp.home, "unit.json");
    await writeJsonAtomic(file, { keep: "no", stale: "yes" });

    await writeJsonAtomic(file, { keep: "yes" });

    expect(JSON.parse(await fs.readFile(file, "utf8"))).toEqual({ keep: "yes" });
  });

  test("leaves no temporary files behind after successful writes", async () => {
    const file = path.join(tmp.home, "unit.json");

    await writeJsonAtomic(file, { a: 1 });
    await writeJsonAtomic(file, { a: 2 });

    expect(await readdirSorted(tmp.home)).toEqual(["unit.json"]);
  });

  test("names the path it could not write when the parent directory does not exist", async () => {
    const file = path.join(tmp.home, "missing-dir", "unit.json");

    // The whole destination, not just its parent: an error naming only the randomly-suffixed temp
    // file leaves a reader with nothing to act on.
    await expect(writeJsonAtomic(file, { a: 1 })).rejects.toThrow(file);
  });

  test("creates nothing when the parent directory does not exist", async () => {
    await writeJsonAtomic(path.join(tmp.home, "missing-dir", "unit.json"), { a: 1 }).catch(
      () => undefined,
    );

    expect(await readdirSorted(tmp.home)).toEqual([]);
  });

  test("reports a failure to install the file rather than succeeding silently", async () => {
    const target = path.join(tmp.home, "occupied");
    await fs.mkdir(target);
    await fs.writeFile(path.join(target, "keep.txt"), "original", "utf8");

    await expect(writeJsonAtomic(target, { a: 1 })).rejects.toThrow();
  });

  test("leaves no temporary residue behind when the rename fails", async () => {
    const target = path.join(tmp.home, "occupied");
    await fs.mkdir(target);
    await fs.writeFile(path.join(target, "keep.txt"), "original", "utf8");

    await writeJsonAtomic(target, { a: 1 }).catch(() => undefined);

    expect(await readdirSorted(tmp.home)).toEqual(["occupied"]);
  });

  test("rejects an unserialisable value without disturbing the existing file", async () => {
    const file = path.join(tmp.home, "unit.json");
    await writeJsonAtomic(file, { good: true });
    const circular: Record<string, unknown> = {};
    circular.self = circular;

    await expect(writeJsonAtomic(file, circular)).rejects.toThrow();

    expect(JSON.parse(await fs.readFile(file, "utf8"))).toEqual({ good: true });
    expect(await readdirSorted(tmp.home)).toEqual(["unit.json"]);
  });

  describe("when the destination is a symlink", () => {
    test("updates the linked file and leaves the link in place", async () => {
      const real = path.join(tmp.home, "real.json");
      const link = path.join(tmp.home, "link.json");
      await fs.writeFile(real, JSON.stringify({ a: 1 }), "utf8");
      await fs.symlink(real, link);

      await writeJsonAtomic(link, { a: 2 });

      expect((await fs.lstat(link)).isSymbolicLink()).toBe(true);
      expect(JSON.parse(await fs.readFile(real, "utf8"))).toEqual({ a: 2 });
    });

    test("resolves a link written as a path relative to the link itself", async () => {
      const nested = path.join(tmp.home, "nested");
      await fs.mkdir(nested);
      const real = path.join(nested, "real.json");
      await fs.writeFile(real, JSON.stringify({ a: 1 }), "utf8");
      await fs.symlink(path.join("nested", "real.json"), path.join(tmp.home, "link.json"));

      await writeJsonAtomic(path.join(tmp.home, "link.json"), { a: 2 });

      expect(JSON.parse(await fs.readFile(real, "utf8"))).toEqual({ a: 2 });
    });

    test("writes the file a link names even when it does not exist yet", async () => {
      const real = path.join(tmp.home, "real.json");
      const link = path.join(tmp.home, "link.json");
      await fs.symlink(real, link);

      await writeJsonAtomic(link, { a: 1 });

      expect(JSON.parse(await fs.readFile(real, "utf8"))).toEqual({ a: 1 });
      expect((await fs.lstat(link)).isSymbolicLink()).toBe(true);
    });

    test("follows a chain of links to its end instead of overwriting a link along the way", async () => {
      const first = path.join(tmp.home, "first.json");
      const second = path.join(tmp.home, "second.json");
      const real = path.join(tmp.home, "real.json");
      await fs.symlink(second, first);
      await fs.symlink(real, second);

      await writeJsonAtomic(first, { a: 1 });

      expect((await fs.lstat(second)).isSymbolicLink()).toBe(true);
      expect(JSON.parse(await fs.readFile(real, "utf8"))).toEqual({ a: 1 });
    });

    test("refuses a link that points around in a circle rather than destroying one of them", async () => {
      const left = path.join(tmp.home, "left.json");
      const right = path.join(tmp.home, "right.json");
      await fs.symlink(right, left);
      await fs.symlink(left, right);

      await expect(writeJsonAtomic(left, { a: 1 })).rejects.toThrow(left);

      expect((await fs.lstat(right)).isSymbolicLink()).toBe(true);
    });

    test("names the destination it was asked for when the link points nowhere writable", async () => {
      const link = path.join(tmp.home, "link.json");
      await fs.symlink(path.join(tmp.home, "missing-dir", "real.json"), link);

      await expect(writeJsonAtomic(link, { a: 1 })).rejects.toThrow(link);
    });
  });
});

describe("readJsonFile", () => {
  let tmp: TmpHome;

  beforeEach(async () => {
    tmp = await makeTmpHome();
  });

  afterEach(async () => {
    await tmp.cleanup();
  });

  test("reports a file that is simply not there as absent", async () => {
    expect((await readJsonFile(path.join(tmp.home, "nope.json"))).status).toBe("absent");
  });

  test("names the file it could not parse", async () => {
    const brokenPath = path.join(tmp.home, "broken.json");
    await fs.writeFile(brokenPath, "{ not json", "utf8");

    const result = await readJsonFile(brokenPath);

    if (result.status !== "unparseable") {
      throw new Error(`expected unparseable, got ${result.status}`);
    }
    expect(result.message).toContain(brokenPath);
  });

  test("treats an empty file as unparseable rather than as an empty object", async () => {
    const emptyPath = path.join(tmp.home, "empty.json");
    await fs.writeFile(emptyPath, "", "utf8");

    expect((await readJsonFile(emptyPath)).status).toBe("unparseable");
  });

  test("reports a path that is a directory as unreadable rather than throwing", async () => {
    const asDirectory = path.join(tmp.home, "nori.json");
    await fs.mkdir(asDirectory);

    const result = await readJsonFile(asDirectory);

    expect(result.status).toBe("unreadable");
    if (result.status !== "unreadable") {
      throw new Error("unreachable");
    }
    expect(result.message).toContain(asDirectory);
  });

  test.skipIf(!permissionsApply())(
    "reports a file it lacks permission to open as unreadable rather than throwing",
    async () => {
      const locked = path.join(tmp.home, "locked.json");
      await fs.writeFile(locked, "{}", "utf8");
      await fs.chmod(locked, 0o000);

      const result = await readJsonFile(locked);

      await fs.chmod(locked, 0o644);
      expect(result.status).toBe("unreadable");
    },
  );

  test("returns the parsed value for a readable file", async () => {
    const file = path.join(tmp.home, "unit.json");
    await fs.writeFile(file, JSON.stringify({ name: "foo" }), "utf8");

    const result = await readJsonFile(file);

    if (result.status !== "ok") {
      throw new Error(`expected ok, got ${result.status}`);
    }
    expect(result.value).toEqual({ name: "foo" });
  });
});
