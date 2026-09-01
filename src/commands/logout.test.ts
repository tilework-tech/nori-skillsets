import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { logout } from "./logout.js";
import { loadCredentials, saveCredentials } from "../core/credentials.js";
import { credentialsPath } from "../core/paths.js";
import { makeTmpHome, type TmpHome } from "../testing/tmpHome.js";

let tmp: TmpHome;

beforeEach(async () => {
  tmp = await makeTmpHome();
});

afterEach(async () => {
  await tmp.cleanup();
});

describe("logout", () => {
  test("clears stored credentials", async () => {
    await saveCredentials({ registrar: "https://r.example.com", token: "pat_abc" }, tmp.env);

    const result = await logout(tmp.env);

    expect(result.ok).toBe(true);
    const load = await loadCredentials(tmp.env);
    expect(load.ok && load.credentials).toEqual({});
  });

  test("succeeds when no credentials are stored", async () => {
    const result = await logout(tmp.env);

    expect(result.ok).toBe(true);
  });

  test("reports the path that was cleared", async () => {
    const result = await logout(tmp.env);

    expect(result.ok && result).toMatchObject({
      ok: true,
      path: credentialsPath(tmp.env),
    });
  });
});
