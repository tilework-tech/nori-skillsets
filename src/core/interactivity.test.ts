import { describe, expect, test } from "vitest";

import { isHeadlessEnvironment, isInteractive, isTruthyEnvValue } from "./interactivity.js";

const tty = { isTTY: true as boolean | undefined };
const noTty = { isTTY: false as boolean | undefined };
const undefinedTty = { isTTY: undefined as boolean | undefined };

describe("isInteractive", () => {
  test("returns true when both stdin and stdout are TTY and CI is not set", () => {
    expect(isInteractive({ stdin: tty, stdout: tty, env: {} })).toBe(true);
  });

  test("returns false when stdin is not TTY", () => {
    expect(isInteractive({ stdin: noTty, stdout: tty, env: {} })).toBe(false);
  });

  test("returns false when stdout is not TTY", () => {
    expect(isInteractive({ stdin: tty, stdout: noTty, env: {} })).toBe(false);
  });

  test("returns false when stdin.isTTY is undefined", () => {
    expect(isInteractive({ stdin: undefinedTty, stdout: tty, env: {} })).toBe(false);
  });

  test("returns false when stdout.isTTY is undefined", () => {
    expect(isInteractive({ stdin: tty, stdout: undefinedTty, env: {} })).toBe(false);
  });

  test("returns false when CI env var is truthy", () => {
    expect(isInteractive({ stdin: tty, stdout: tty, env: { CI: "true" } })).toBe(false);
  });

  test("returns false when CI env var is '1'", () => {
    expect(isInteractive({ stdin: tty, stdout: tty, env: { CI: "1" } })).toBe(false);
  });

  test("returns true when CI env var is '0'", () => {
    expect(isInteractive({ stdin: tty, stdout: tty, env: { CI: "0" } })).toBe(true);
  });

  test("returns true when CI env var is 'false'", () => {
    expect(isInteractive({ stdin: tty, stdout: tty, env: { CI: "false" } })).toBe(true);
  });

  test("returns true when CI env var is empty string", () => {
    expect(isInteractive({ stdin: tty, stdout: tty, env: { CI: "" } })).toBe(true);
  });

  test("returns false when nonInteractiveFlag is true regardless of TTY", () => {
    expect(isInteractive({ stdin: tty, stdout: tty, env: {}, nonInteractiveFlag: true })).toBe(
      false,
    );
  });

  test("returns true when nonInteractiveFlag is false and TTY is available", () => {
    expect(isInteractive({ stdin: tty, stdout: tty, env: {}, nonInteractiveFlag: false })).toBe(
      true,
    );
  });
});

describe("isHeadlessEnvironment", () => {
  test("returns true when SSH_TTY is set", () => {
    expect(isHeadlessEnvironment({ SSH_TTY: "/dev/pts/0" })).toBe(true);
  });

  test("returns true when SSH_CONNECTION is set", () => {
    expect(isHeadlessEnvironment({ SSH_CONNECTION: "1.2.3.4 5678 5.6.7.8 22" })).toBe(true);
  });

  test("returns true when SSH_CLIENT is set", () => {
    expect(isHeadlessEnvironment({ SSH_CLIENT: "1.2.3.4 5678 22" })).toBe(true);
  });

  test("returns false when no SSH vars are set", () => {
    expect(isHeadlessEnvironment({})).toBe(false);
  });

  test("returns false when SSH vars are empty strings", () => {
    expect(isHeadlessEnvironment({ SSH_TTY: "", SSH_CONNECTION: "", SSH_CLIENT: "" })).toBe(false);
  });
});

describe("isTruthyEnvValue", () => {
  test.each([undefined, null, "", "0", "false", "FALSE", "False"])(
    "returns false for %j",
    (value) => {
      expect(isTruthyEnvValue(value as string | undefined)).toBe(false);
    },
  );

  test.each(["true", "1", "yes", "TRUE", "anything"])("returns true for %j", (value) => {
    expect(isTruthyEnvValue(value)).toBe(true);
  });
});
