import { describe, expect, test } from "vitest";

import { validateUnitName } from "./names.js";

describe("validateUnitName", () => {
  test.each([
    "foo",
    "foo-skillset",
    "foo.skill",
    "foo_bar",
    "a",
    "nori-skillsets-2",
    "a1.b2_c3-d4",
    "a".repeat(128),
  ])("accepts %j", (name) => {
    expect(validateUnitName(name)).toEqual([]);
  });

  test.each(["console", "conquer", "com10", "nullify", "auxiliary"])(
    "accepts %j, which merely starts with a reserved word",
    (name) => {
      expect(validateUnitName(name)).toEqual([]);
    },
  );

  test.each([
    ["", "empty string"],
    ["   ", "whitespace only"],
    ["Foo", "uppercase"],
    ["-foo", "leading dash"],
    ["foo-", "trailing dash"],
    [".foo", "leading dot"],
    ["_foo", "leading underscore"],
    [".", "current directory"],
    ["..", "parent directory"],
    ["../escape", "traversal"],
    ["foo\\bar", "backslash"],
    ["foo bar", "embedded space"],
    ["foo ", "trailing space"],
    ["foo.", "trailing dot"],
    ["lpt9.txt", "windows reserved with extension"],
    ["café", "non-ascii"],
    ["foo\u0000bar", "null byte"],
    ["a".repeat(129), "one over the length limit"],
  ])("rejects %j (%s)", (name) => {
    expect(validateUnitName(name).length).toBeGreaterThan(0);
  });

  test("rejects a path separator, saying so", () => {
    expect(validateUnitName("foo/bar").join(" ")).toMatch(/separator|"\/"/);
  });

  test("rejects a reserved device name for being reserved, not for its punctuation", () => {
    expect(validateUnitName("con").join(" ")).toMatch(/reserved/i);
  });

  test("rejects an over-long name for its length, reporting the actual length", () => {
    const reasons = validateUnitName("a".repeat(200)).join(" ");

    expect(reasons).toMatch(/length|characters/i);
    expect(reasons).toContain("200");
  });

  test("reports each distinct problem separately rather than stopping at the first", () => {
    const reasons = validateUnitName("Foo Bar/baz");

    expect(reasons.length).toBeGreaterThanOrEqual(2);
    expect(reasons.join(" ")).toMatch(/lowercase|uppercase/i);
    expect(reasons.join(" ")).toMatch(/separator|"\/"/);
  });

  test("suggests the lowercase form when case is the only problem", () => {
    expect(validateUnitName("MySkillset").join(" ")).toContain("myskillset");
  });
});
