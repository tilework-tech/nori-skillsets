import fs from "node:fs/promises";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import {
  clearCredentials,
  loadCredentials,
  resolveCredentials,
  saveCredentials,
} from "./credentials.js";
import { credentialsPath } from "./paths.js";
import { makeTmpHome, permissionsApply, type TmpHome } from "../testing/tmpHome.js";

let tmp: TmpHome;

beforeEach(async () => {
  tmp = await makeTmpHome();
});

afterEach(async () => {
  await tmp.cleanup();
});

const seedCredentialsFile = async (contents: string): Promise<string> => {
  const file = credentialsPath(tmp.env);
  await fs.writeFile(file, contents, "utf8");
  return file;
};

describe("a credentials file that has never been written", () => {
  test("loads as empty rather than as an error", async () => {
    const load = await loadCredentials(tmp.env);

    expect(load.ok && load.credentials).toEqual({});
  });
});

describe("round trip", () => {
  test("reads back what was written", async () => {
    await saveCredentials({ registrar: "https://r.example.com", token: "pat_abc" }, tmp.env);

    const load = await loadCredentials(tmp.env);
    expect(load.ok && load.credentials).toEqual({
      registrar: "https://r.example.com",
      token: "pat_abc",
    });
  });

  test("creates the nori home when it does not exist yet", async () => {
    await fs.rm(tmp.home, { recursive: true, force: true });

    await saveCredentials({ registrar: "https://r.example.com", token: "pat_abc" }, tmp.env);

    const load = await loadCredentials(tmp.env);
    expect(load.ok && load.credentials).toMatchObject({ registrar: "https://r.example.com" });
  });
});

describe("keys this version does not know about", () => {
  test("survive a write performed by this version", async () => {
    await seedCredentialsFile(
      JSON.stringify({ registrar: "https://old.com", token: "t", futureKey: { nested: 1 } }),
    );

    const load = await loadCredentials(tmp.env);
    if (!load.ok) throw new Error(load.message);
    await saveCredentials({ ...load.credentials, token: "t2" }, tmp.env);

    const onDisk = JSON.parse(await fs.readFile(credentialsPath(tmp.env), "utf8"));
    expect(onDisk.futureKey).toEqual({ nested: 1 });
    expect(onDisk.token).toBe("t2");
  });
});

describe("a credentials file that cannot be understood", () => {
  test.each([
    ["it is not JSON", "{ not json", "CREDENTIALS_UNPARSEABLE"],
    ["it is empty", "", "CREDENTIALS_UNPARSEABLE"],
    ["a known key has the wrong type", '{"registrar": 42}', "CREDENTIALS_INVALID"],
  ])("when %s, reports the right code", async (_label, contents, expectedCode) => {
    await seedCredentialsFile(contents);

    const load = await loadCredentials(tmp.env);

    expect(!load.ok && load.code).toBe(expectedCode);
  });
});

describe.skipIf(!permissionsApply())("file permissions", () => {
  test("saveCredentials creates the file with 0o600", async () => {
    await saveCredentials({ registrar: "https://r.example.com", token: "pat_x" }, tmp.env);

    const stat = await fs.stat(credentialsPath(tmp.env));
    expect(stat.mode & 0o777).toBe(0o600);
  });

  test("loadCredentials fails when the file is unreadable", async () => {
    const file = await seedCredentialsFile('{"registrar":"https://r.example.com"}');
    await fs.chmod(file, 0o000);

    const load = await loadCredentials(tmp.env);

    await fs.chmod(file, 0o600);
    expect(!load.ok && load.code).toBe("CREDENTIALS_UNREADABLE");
  });
});

describe("resolveCredentials", () => {
  test("returns env vars over stored values", async () => {
    await saveCredentials({ registrar: "https://file.com", token: "file_token" }, tmp.env);

    const resolved = await resolveCredentials({
      ...tmp.env,
      NORI_REGISTRAR: "https://env.com",
      NORI_TOKEN: "env_token",
    });

    expect(resolved).toEqual({ registrar: "https://env.com", token: "env_token" });
  });

  test("falls back to file when env vars are absent", async () => {
    await saveCredentials({ registrar: "https://file.com", token: "file_token" }, tmp.env);

    const resolved = await resolveCredentials(tmp.env);

    expect(resolved).toEqual({ registrar: "https://file.com", token: "file_token" });
  });

  test("returns undefined fields when nothing is stored and no env vars", async () => {
    const resolved = await resolveCredentials(tmp.env);

    expect(resolved).toEqual({ registrar: undefined, token: undefined });
  });

  test("mixes env and file sources field by field", async () => {
    await saveCredentials({ registrar: "https://file.com", token: "file_token" }, tmp.env);

    const resolved = await resolveCredentials({
      ...tmp.env,
      NORI_TOKEN: "env_token",
    });

    expect(resolved).toEqual({ registrar: "https://file.com", token: "env_token" });
  });
});

describe("repo field", () => {
  test("stores and loads a repo URL alongside registrar and token", async () => {
    await saveCredentials(
      { registrar: "https://r.example.com", token: "pat_abc", repo: "https://github.com/org/repo" },
      tmp.env,
    );

    const load = await loadCredentials(tmp.env);
    expect(load.ok && load.credentials).toMatchObject({
      repo: "https://github.com/org/repo",
    });
  });

  test("resolves NORI_REPO from env over stored value", async () => {
    await saveCredentials(
      { registrar: "https://r.example.com", token: "t", repo: "https://stored.com/repo" },
      tmp.env,
    );

    const resolved = await resolveCredentials({
      ...tmp.env,
      NORI_REPO: "https://env.com/repo",
    });

    expect(resolved.repo).toBe("https://env.com/repo");
  });

  test("falls back to stored repo when NORI_REPO is absent", async () => {
    await saveCredentials(
      { registrar: "https://r.example.com", token: "t", repo: "https://stored.com/repo" },
      tmp.env,
    );

    const resolved = await resolveCredentials(tmp.env);

    expect(resolved.repo).toBe("https://stored.com/repo");
  });

  test("returns undefined repo when nothing is configured", async () => {
    const resolved = await resolveCredentials(tmp.env);

    expect(resolved.repo).toBeUndefined();
  });
});

describe("clearCredentials", () => {
  test("removes the file", async () => {
    await saveCredentials({ registrar: "https://r.example.com", token: "pat_x" }, tmp.env);
    await clearCredentials(tmp.env);

    const load = await loadCredentials(tmp.env);
    expect(load.ok && load.credentials).toEqual({});
  });

  test("succeeds when the file is already absent", async () => {
    await expect(clearCredentials(tmp.env)).resolves.not.toThrow();
  });
});
