import { describe, expect, test } from "vitest";

import { hashKeyValue, mergeKeys } from "./merge.js";

describe("merging managed keys into a JSON object", () => {
  test("writes managed keys into an empty object", () => {
    const result = mergeKeys({}, { hooks: { PreToolUse: [] } });
    expect(result).toEqual({ hooks: { PreToolUse: [] } });
  });

  test("preserves keys not in the managed set", () => {
    const existing = { permissions: { allow: ["Read"] }, model: "opus" };
    const result = mergeKeys(existing, { hooks: { PreToolUse: [] } });
    expect(result).toEqual({
      permissions: { allow: ["Read"] },
      model: "opus",
      hooks: { PreToolUse: [] },
    });
  });

  test("overwrites existing values for managed keys", () => {
    const existing = { hooks: { old: true }, permissions: {} };
    const result = mergeKeys(existing, { hooks: { new: true } });
    expect(result).toEqual({ hooks: { new: true }, permissions: {} });
  });
});

describe("hashing key values for drift detection", () => {
  test("produces the same hash for the same value", () => {
    const a = hashKeyValue({ PreToolUse: [] });
    const b = hashKeyValue({ PreToolUse: [] });
    expect(a).toBe(b);
  });

  test("produces different hashes for different values", () => {
    const a = hashKeyValue({ PreToolUse: [] });
    const b = hashKeyValue({ PostToolUse: [] });
    expect(a).not.toBe(b);
  });
});
