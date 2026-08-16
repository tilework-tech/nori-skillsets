import { describe, expect, test } from "vitest";

import { nearestMatches } from "./suggest.js";

describe("nearestMatches", () => {
  test.each([
    ["a substituted character", "clause"],
    ["a missing character", "clade"],
    ["an extra character", "claudde"],
  ])("recovers the intended candidate from %s", (_label, typo) => {
    // `toEqual` rather than `toContain`: a suggester that simply offers everything is no help.
    expect(nearestMatches(typo, ["claude", "codex", "cursor"])).toEqual(["claude"]);
  });

  test("treats two transposed characters as the single slip they are", () => {
    // "cluade" is two substitutions away from "cluaxy" and one transposition away from "claude".
    // Counting a transposition as two edits makes them tie, so this is what distinguishes
    // measuring the typo a keyboard produces from measuring raw edits.
    expect(nearestMatches("cluade", ["claude", "cluaxy"])).toEqual(["claude"]);
  });

  test("offers only the nearest candidate when a further one also passes the threshold", () => {
    // "book" is one edit away and "brook" is two. Both are near enough to be offered at all, so
    // returning both would mean the ranking was never applied.
    expect(nearestMatches("bookk", ["book", "brook"])).toEqual(["book"]);
  });

  test("offers every candidate that is equally near, rather than picking one arbitrarily", () => {
    expect(nearestMatches("bat", ["cat", "bad", "dog"]).sort()).toEqual(["bad", "cat"]);
  });

  test("excludes a candidate that is technically close but too short to be a typo of it", () => {
    // "dog" is three edits from "bat" — inside the edit budget, yet nothing like it. Distance
    // alone would offer it; only judging the distance against the length rules it out.
    expect(nearestMatches("bat", ["dog"])).toEqual([]);
  });

  test("offers nothing at all for input unlike any candidate", () => {
    expect(nearestMatches("wombat", ["claude", "codex", "cursor"])).toEqual([]);
  });

  test("offers nothing for empty input, which is nearer to everything than to anything", () => {
    expect(nearestMatches("", ["cat", "bad"])).toEqual([]);
  });

  test("matches a candidate the input already spells correctly", () => {
    expect(nearestMatches("codex", ["claude", "codex", "cursor"])).toEqual(["codex"]);
  });

  test("recognises a candidate the input only got the capitalisation wrong on", () => {
    expect(nearestMatches("Claude", ["claude", "codex"])).toEqual(["claude"]);
  });
});
