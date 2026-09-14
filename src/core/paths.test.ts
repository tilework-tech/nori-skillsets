import os from "node:os";
import path from "node:path";

import { describe, expect, test } from "vitest";

import { configPath, credentialsPath, noriHome, skillsetDir, skillsetsDir } from "./paths.js";

const DEFAULT_HOME = path.join(os.homedir(), ".nori");

describe("noriHome", () => {
  test("uses NORI_HOME when it is set", () => {
    expect(noriHome({ NORI_HOME: "/tmp/some-root" })).toBe("/tmp/some-root");
  });

  test("falls back to a dot-directory under the user's home when NORI_HOME is unset", () => {
    expect(noriHome({})).toBe(DEFAULT_HOME);
  });

  test.each([
    ["empty", ""],
    ["whitespace", "   "],
  ])("treats an %s NORI_HOME as unset", (_label, value) => {
    expect(noriHome({ NORI_HOME: value })).toBe(DEFAULT_HOME);
  });

  test("honours a relative NORI_HOME, resolved against the working directory", () => {
    const resolved = noriHome({ NORI_HOME: "./relative-root" });

    expect(resolved).toBe(path.resolve("./relative-root"));
    expect(resolved).not.toBe(DEFAULT_HOME);
  });

  test("ignores the v1 override variable so a stale v1 test env cannot redirect writes", () => {
    expect(noriHome({ NORI_GLOBAL_CONFIG: "/tmp/v1-root" })).toBe(DEFAULT_HOME);
  });
});

describe("skillsetsDir", () => {
  test("is the skillsets directory directly under the nori-skillsets home", () => {
    expect(skillsetsDir({ NORI_HOME: "/tmp/some-root" })).toBe(
      path.join("/tmp/some-root", "skillsets"),
    );
  });
});

describe("configPath", () => {
  test("is a file directly under the nori-skillsets home, so NORI_HOME isolates it", () => {
    expect(configPath({ NORI_HOME: "/tmp/some-root" })).toBe(
      path.join("/tmp/some-root", "config.json"),
    );
  });
});

describe("credentialsPath", () => {
  test("is a file directly under the nori-skillsets home, so NORI_HOME isolates it", () => {
    expect(credentialsPath({ NORI_HOME: "/tmp/some-root" })).toBe(
      path.join("/tmp/some-root", "credentials.json"),
    );
  });
});

describe("skillsetDir", () => {
  const env = { NORI_HOME: "/tmp/some-root" };

  test("places a named unit directly inside the skillsets directory", () => {
    expect(skillsetDir("foo", env)).toBe(path.join("/tmp/some-root", "skillsets", "foo"));
  });

  test.each(["../escape", "..", ".", "", "foo/../..", "/etc/passwd", "sub/dir", "./foo"])(
    "refuses to resolve %j outside the skillsets directory",
    (name) => {
      expect(() => skillsetDir(name, env)).toThrow();
    },
  );
});
