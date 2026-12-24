import { spawn } from "node:child_process";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { saveCredentials } from "./credentials.js";
import { runCli } from "../testing/runCli.js";
import { makeTmpHome, type TmpHome } from "../testing/tmpHome.js";

const registrar = "https://registrar.example:8443";
const endpoint = `${registrar}/git/repository.git`;
const token = `nori_testorg_${"a".repeat(64)}`;
const helper = path.resolve("dist/cli/git-credential.js");
let tmp: TmpHome;

const invoke = async (
  input: string,
  operation = "get",
  overrides: NodeJS.ProcessEnv = {},
): Promise<{ code: number | null; stdout: string; stderr: string }> => {
  const child = spawn(
    process.execPath,
    [helper, "--registrar", registrar, "--url", endpoint, operation],
    {
      env: { PATH: process.env.PATH, ...tmp.env, ...overrides },
      stdio: "pipe",
    },
  );
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk: Buffer) => {
    stdout += chunk.toString();
  });
  child.stderr.on("data", (chunk: Buffer) => {
    stderr += chunk.toString();
  });
  child.stdin.end(input);
  return new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (code) => {
      resolve({ code, stdout, stderr });
    });
  });
};
const request = "protocol=https\nhost=registrar.example:8443\npath=git/repository.git\n\n";

beforeEach(async () => {
  tmp = await makeTmpHome();
  await saveCredentials({ registrar, token }, tmp.env);
});
afterEach(async () => {
  await tmp.cleanup();
});

describe("packaged Git credential helper", () => {
  test("config login stores a token usable by Git independently of agent configuration", async () => {
    const next = `nori_testorg_${"d".repeat(64)}`;
    const result = await runCli(
      ["config", "login", "--registrar", registrar, "--token", next, "--json"],
      tmp.env,
    );
    expect(result.exitCode).toBe(0);
    expect(result.stdout + result.stderr).not.toContain(next);
    expect((await invoke(request)).stdout).toContain(`password=${next}\n`);
  });

  test("returns the current stored credential only through the Git helper protocol", async () => {
    const result = await invoke(request);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain(`password=${token}\n`);
    expect(result.stdout).toMatch(/(?:^|\n)username=[^\n]+\n/);
    expect(result.stderr).toBe("");
    const next = `nori_testorg_${"b".repeat(64)}`;
    await saveCredentials({ registrar, token: next }, tmp.env);
    expect((await invoke(request)).stdout).toContain(`password=${next}\n`);
  });

  test.each([
    ["capability[]", "authtype", "state"],
    ["wwwauth[]", 'Basic realm="nori-skillsets"', "Negotiate"],
    ["state[]", "first", "second"],
  ])(
    "accepts repeated %s protocol attributes without changing credential scope",
    async (key, first, second) => {
      const result = await invoke(`${key}=${first}\n${key}=${second}\n${request}`);
      expect(result.code).toBe(0);
      expect(result.stdout).toContain(`password=${token}\n`);
      expect(result.stderr).toBe("");
    },
  );

  test.each([
    ["protocol", "http"],
    ["host", "other.example:8443"],
    ["path", "git/other.git"],
  ])("refuses a duplicate scalar %s identity field", async (key, value) => {
    const result = await invoke(`${key}=${value}\n${request}`);
    expect(result.code).toBe(0);
    expect(result.stdout).toBe("");
    expect(result.stderr).not.toContain(token);
  });

  test.each([
    ["protocol", "protocol=http\nhost=registrar.example:8443\npath=git/repository.git\n\n"],
    ["host", "protocol=https\nhost=other.example:8443\npath=git/repository.git\n\n"],
    ["port", "protocol=https\nhost=registrar.example:9443\npath=git/repository.git\n\n"],
    ["absent port", "protocol=https\nhost=registrar.example\npath=git/repository.git\n\n"],
    ["sibling path", "protocol=https\nhost=registrar.example:8443\npath=git/other.git\n\n"],
    [
      "child path",
      "protocol=https\nhost=registrar.example:8443\npath=git/repository.git/other\n\n",
    ],
    ["absent path", "protocol=https\nhost=registrar.example:8443\n\n"],
  ])("offers no credential when the %s differs", async (_name, input) => {
    const result = await invoke(input);
    expect(result.code).toBe(0);
    expect(result.stdout).toBe("");
    expect(result.stderr).not.toContain(token);
  });

  test("logout removes the helper credential without requiring an agent choice", async () => {
    const logout = await runCli(["config", "logout", "--json"], tmp.env);
    expect(logout.exitCode).toBe(0);
    expect((await invoke(request)).stdout).toBe("");
    expect(logout.stdout + logout.stderr).not.toContain(token);
  });

  test("preserves explicit environment token overrides after logout", async () => {
    const logout = await runCli(["config", "logout"], tmp.env);
    expect(logout.exitCode).toBe(0);
    const override = `nori_testorg_${"c".repeat(64)}`;
    expect(
      (await invoke(request, "get", { NORI_REGISTRAR: registrar, NORI_TOKEN: override })).stdout,
    ).toContain(`password=${override}\n`);
    expect(
      (
        await invoke(request, "get", {
          NORI_REGISTRAR: "https://other.example",
          NORI_TOKEN: override,
        })
      ).stdout,
    ).toBe("");
  });

  test("ignores Git store requests instead of copying a second token into the login store", async () => {
    const result = await invoke(`${request.trim()}\npassword=foreign-token\n\n`, "store");
    expect(result.code).toBe(0);
    expect(result.stdout).toBe("");
    expect((await invoke(request)).stdout).toContain(`password=${token}\n`);
  });
});
