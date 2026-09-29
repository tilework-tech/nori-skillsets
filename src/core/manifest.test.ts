import { describe, expect, test } from "vitest";

import { parseManifest } from "./manifest.js";

const valid = {
  name: "foo-skillset",
  version: "1.2.0",
  type: "skillset",
};

/** Returns the error text for input the test expects to be rejected. */
const errorFor = (input: unknown): string => {
  const result = parseManifest(input);
  if (result.ok) {
    throw new Error(`expected ${JSON.stringify(input)} to be rejected, but it parsed`);
  }
  return result.message;
};

describe("parseManifest", () => {
  test.each(["skillset", "skill", "subagent"])("accepts a unit of type %s", (type) => {
    expect(parseManifest({ ...valid, type }).ok).toBe(true);
  });

  test("preserves every optional field it accepts", () => {
    const full = {
      ...valid,
      description: "does a thing",
      owner: "jane@corp.com",
      license: "Apache-2.0",
      keywords: ["a", "b"],
      dependencies: {
        skills: { "foo-skill": "1.0.0" },
        agents: { "bar-subagent": "0.3.0" },
      },
      scripts: ["setup.sh"],
    };

    const result = parseManifest(full);

    if (!result.ok) {
      throw new Error(result.message);
    }
    expect(result.value).toEqual(full);
  });

  test.each(["name", "version", "type"])(
    "rejects a manifest missing %s, naming the field",
    (field) => {
      const incomplete: Record<string, unknown> = { ...valid };
      delete incomplete[field];

      expect(errorFor(incomplete)).toContain(field);
    },
  );

  test("lists the valid unit types when type is not one of them", () => {
    const message = errorFor({ ...valid, type: "skilset" });

    expect(message).toMatch(/\bskillset\b/);
    expect(message).toMatch(/\bskill\b/);
    expect(message).toMatch(/\bsubagent\b/);
  });

  test("names the offending key when the manifest has a typo'd field", () => {
    expect(errorFor({ ...valid, descriptoin: "typo" })).toContain("descriptoin");
  });

  test("names the offending key when a nested dependency group is typo'd", () => {
    expect(errorFor({ ...valid, dependencies: { skil: { "foo-skill": "1.0.0" } } })).toContain(
      "skil",
    );
  });

  test("rejects the retired subagents dependency group, naming it", () => {
    expect(
      errorFor({ ...valid, dependencies: { subagents: { "bar-subagent": "0.3.0" } } }),
    ).toContain("subagents");
  });

  test.each([
    ["a two-part version", "1.2"],
    ["a caret range", "^1.0.0"],
    ["a tilde range", "~1.0.0"],
    ["a comparator range", ">=1.0.0"],
    ["a v-prefixed version", "v1.2.0"],
    ["a padded version", " 1.2.0 "],
    ["a build-suffixed version", "1.2.3+build"],
    ["the empty string", ""],
  ])("rejects %s as the unit version, naming the field", (_label, version) => {
    expect(errorFor({ ...valid, version })).toContain("version");
  });

  test.each(["1.2", "^1.0.0", "v1.0.0", " 1.0.0 "])(
    "rejects %j as a dependency version, naming the dependency",
    (version) => {
      expect(errorFor({ ...valid, dependencies: { skills: { "foo-skill": version } } })).toContain(
        "foo-skill",
      );
    },
  );

  test("echoes the received value and names the rule when it rejects a range", () => {
    const message = errorFor({ ...valid, version: "^1.0.0" });

    expect(message).toContain("^1.0.0");
    expect(message).toMatch(/range/i);
  });

  test("accepts a prerelease version", () => {
    expect(parseManifest({ ...valid, version: "1.0.0-beta.1" }).ok).toBe(true);
  });

  test.each([
    ["null", null],
    ["an array", []],
    ["a string", "not a manifest"],
    ["a number", 7],
  ])("rejects %s in place of an object", (_label, input) => {
    expect(errorFor(input).length).toBeGreaterThan(0);
  });

  test("reports every problem at once rather than stopping at the first", () => {
    const message = errorFor({ name: "foo", version: "nope", type: "wrong" });

    expect(message).toContain("version");
    expect(message).toContain("type");
  });
});
