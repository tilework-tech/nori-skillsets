import fs from "node:fs/promises";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { login } from "./login.js";
import { loadCredentials, saveCredentials } from "../core/credentials.js";
import { credentialsPath } from "../core/paths.js";
import { makeTmpHome, permissionsApply, type TmpHome } from "../testing/tmpHome.js";

let tmp: TmpHome;

beforeEach(async () => {
  tmp = await makeTmpHome();
});

afterEach(async () => {
  await tmp.cleanup();
});

describe("login", () => {
  test("stores both registrar and token", async () => {
    const result = await login({ registrar: "https://r.example.com", token: "pat_abc" }, tmp.env);

    expect(result.ok).toBe(true);

    const load = await loadCredentials(tmp.env);
    expect(load.ok && load.credentials).toMatchObject({
      registrar: "https://r.example.com",
      token: "pat_abc",
    });
  });

  test("overwrites existing credentials", async () => {
    await saveCredentials({ registrar: "https://old.com", token: "old_token" }, tmp.env);

    const result = await login({ registrar: "https://new.com", token: "new_token" }, tmp.env);

    expect(result.ok).toBe(true);
    const load = await loadCredentials(tmp.env);
    expect(load.ok && load.credentials).toMatchObject({
      registrar: "https://new.com",
      token: "new_token",
    });
  });

  test("reports the path where credentials were stored", async () => {
    const result = await login({ registrar: "https://r.example.com", token: "pat_abc" }, tmp.env);

    expect(result.ok && result).toMatchObject({
      ok: true,
      registrar: "https://r.example.com",
      path: credentialsPath(tmp.env),
    });
  });
});

describe.skipIf(!permissionsApply())("login failure", () => {
  test("returns failure when credentials file is unreadable", async () => {
    await fs.writeFile(credentialsPath(tmp.env), '{"registrar":"x"}', "utf8");
    await fs.chmod(credentialsPath(tmp.env), 0o000);

    const result = await login({ registrar: "https://r.example.com", token: "pat_abc" }, tmp.env);

    await fs.chmod(credentialsPath(tmp.env), 0o600);
    expect(result.ok).toBe(false);
  });
});
