import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { logout } from "./logout.js";
import { loadCredentials, saveCredentials } from "../core/credentials.js";
import { credentialsPath } from "../core/paths.js";
import { makeTmpHome, type TmpHome } from "../testing/tmpHome.js";
import type { LogoutDeps } from "./logout.js";

let tmp: TmpHome;

beforeEach(async () => {
  tmp = await makeTmpHome();
});

afterEach(async () => {
  await tmp.cleanup();
});

const trackingDeps = () => {
  const firebaseClearCalls: void[] = [];
  const deps: LogoutDeps & { firebaseClearCalls: void[] } = {
    firebaseClearCalls,
    clearFirebase: async () => {
      firebaseClearCalls.push(undefined);
    },
  };
  return deps;
};

describe("logout", () => {
  test("clears stored credentials", async () => {
    await saveCredentials({ registrar: "https://r.example.com", token: "pat_abc" }, tmp.env);
    const deps = trackingDeps();

    const result = await logout(tmp.env, deps);

    expect(result.ok).toBe(true);
    const load = await loadCredentials(tmp.env);
    expect(load.ok && load.credentials).toEqual({});
  });

  test("succeeds when no credentials are stored", async () => {
    const deps = trackingDeps();

    const result = await logout(tmp.env, deps);

    expect(result.ok).toBe(true);
  });

  test("reports the path that was cleared", async () => {
    const deps = trackingDeps();

    const result = await logout(tmp.env, deps);

    expect(result.ok && result).toMatchObject({
      ok: true,
      path: credentialsPath(tmp.env),
    });
  });

  test("calls clearFirebase", async () => {
    await saveCredentials({ registrar: "https://r.example.com", token: "tok_123" }, tmp.env);
    const deps = trackingDeps();

    await logout(tmp.env, deps);

    expect(deps.firebaseClearCalls).toHaveLength(1);
  });

  test("still clears credentials when clearFirebase throws", async () => {
    await saveCredentials({ registrar: "https://r.example.com", token: "tok_123" }, tmp.env);
    const deps: LogoutDeps = {
      clearFirebase: async () => {
        throw new Error("Firebase not initialized");
      },
    };

    const result = await logout(tmp.env, deps);

    expect(result.ok).toBe(true);
    const load = await loadCredentials(tmp.env);
    expect(load.ok && load.credentials).toEqual({});
  });

  test("still calls clearFirebase even when no credentials exist", async () => {
    const deps = trackingDeps();

    await logout(tmp.env, deps);

    expect(deps.firebaseClearCalls).toHaveLength(1);
  });
});
