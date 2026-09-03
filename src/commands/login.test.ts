import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { login } from "./login.js";
import { loadCredentials, saveCredentials } from "../core/credentials.js";
import { credentialsPath } from "../core/paths.js";
import { makeTmpHome, type TmpHome } from "../testing/tmpHome.js";
import type { Fetcher } from "../core/registrar.js";

let tmp: TmpHome;

beforeEach(async () => {
  tmp = await makeTmpHome();
});

afterEach(async () => {
  await tmp.cleanup();
});

const REGISTRAR = "https://r.example.com";
const API_KEY = `nori_testorg_${"a".repeat(64)}`;
const OTHER_API_KEY = `nori_testorg_${"b".repeat(64)}`;

const makeAuthConfigFetcher = (
  firebaseConfig = { apiKey: "k", authDomain: "d", projectId: "p", appId: "a" },
): { fetcher: Fetcher; requests: Array<{ url: string; method: string }> } => {
  const requests: Array<{ url: string; method: string }> = [];
  const fetcher: Fetcher = async (url, init) => {
    requests.push({ url, method: init?.method ?? "GET" });

    if (url.endsWith("/api/auth/config")) {
      return new Response(JSON.stringify({ enabled: true, firebase: firebaseConfig }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (url.endsWith("/api/auth/session")) {
      return new Response(JSON.stringify({ user: "alice@example.com", session: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    if (url.endsWith("/api/auth/check-access")) {
      return new Response(JSON.stringify({ organizations: ["org1"], isAdmin: false }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response("not found", { status: 404 });
  };
  return { fetcher, requests };
};

describe("login — non-interactive with --token", () => {
  test("stores registrar and a valid nori_ API key in credentials", async () => {
    const result = await login(
      { registrar: REGISTRAR, token: API_KEY, interactive: false },
      tmp.env,
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const load = await loadCredentials(tmp.env);
    expect(load.ok && load.credentials).toMatchObject({
      registrar: REGISTRAR,
      token: API_KEY,
    });
  });

  test("reports the credentials path on success", async () => {
    const result = await login(
      { registrar: REGISTRAR, token: API_KEY, interactive: false },
      tmp.env,
    );

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.path).toBe(credentialsPath(tmp.env));
      expect(result.registrar).toBe(REGISTRAR);
      expect(result.method).toBe("token");
    }
  });

  test("overwrites previously stored credentials", async () => {
    await saveCredentials({ registrar: "https://old.com", token: "old" }, tmp.env);

    const result = await login(
      { registrar: REGISTRAR, token: OTHER_API_KEY, interactive: false },
      tmp.env,
    );

    expect(result.ok).toBe(true);
    const load = await loadCredentials(tmp.env);
    expect(load.ok && load.credentials).toMatchObject({
      registrar: REGISTRAR,
      token: OTHER_API_KEY,
    });
  });

  test("rejects a token that is not a nori_ API key and stores nothing", async () => {
    const result = await login(
      { registrar: REGISTRAR, token: "pat_abc", interactive: false },
      tmp.env,
    );

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("INVALID_API_TOKEN");
    }

    const load = await loadCredentials(tmp.env);
    expect(load.ok && load.credentials).toEqual({});
  });

  test("rejects a nori_ token whose secret is the wrong length", async () => {
    const nearMiss = `nori_testorg_${"a".repeat(63)}`;

    const result = await login(
      { registrar: REGISTRAR, token: nearMiss, interactive: false },
      tmp.env,
    );

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("INVALID_API_TOKEN");
    }

    const load = await loadCredentials(tmp.env);
    expect(load.ok && load.credentials).toEqual({});
  });

  test("does not overwrite existing credentials when the new token is malformed", async () => {
    await saveCredentials({ registrar: "https://old.com", token: OTHER_API_KEY }, tmp.env);

    const result = await login(
      { registrar: REGISTRAR, token: "not-a-key", interactive: false },
      tmp.env,
    );

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("INVALID_API_TOKEN");
    }
    const load = await loadCredentials(tmp.env);
    expect(load.ok && load.credentials).toMatchObject({
      registrar: "https://old.com",
      token: OTHER_API_KEY,
    });
  });
});

describe("login — non-interactive with --email and --password", () => {
  test("authenticates via Firebase and stores the resulting token", async () => {
    const { fetcher } = makeAuthConfigFetcher();

    const result = await login(
      { registrar: REGISTRAR, email: "alice@example.com", password: "pass123", interactive: false },
      tmp.env,
      {
        fetcher,
        emailSignIn: async (_config, email) => `id-token-for-${email}`,
      },
    );

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.method).toBe("email");
    }

    const load = await loadCredentials(tmp.env);
    expect(load.ok && load.credentials).toMatchObject({ registrar: REGISTRAR });
    expect(
      load.ok && typeof load.credentials.token === "string" && load.credentials.token.length > 0,
    ).toBe(true);
  });

  test("returns AUTH_FAILED when Firebase sign-in throws", async () => {
    const { fetcher } = makeAuthConfigFetcher();

    const result = await login(
      { registrar: REGISTRAR, email: "alice@example.com", password: "wrong", interactive: false },
      tmp.env,
      {
        fetcher,
        emailSignIn: async () => {
          throw new Error("auth/wrong-password");
        },
      },
    );

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("AUTH_FAILED");
    }
  });
});

describe("login — non-interactive flag validation", () => {
  test("requires --registrar when no flags are given", async () => {
    const result = await login({ interactive: false }, tmp.env);

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("MISSING_REGISTRAR");
    }
  });

  test("requires --token or --email/--password when --registrar is given alone", async () => {
    const result = await login({ registrar: REGISTRAR, interactive: false }, tmp.env);

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("INVALID_FLAGS");
    }
  });

  test("rejects --email without --password", async () => {
    const result = await login(
      { registrar: REGISTRAR, email: "alice@example.com", interactive: false },
      tmp.env,
    );

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("INVALID_FLAGS");
    }
  });

  test("rejects --password without --email", async () => {
    const result = await login(
      { registrar: REGISTRAR, password: "pass123", interactive: false },
      tmp.env,
    );

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("INVALID_FLAGS");
    }
  });

  test("rejects --token combined with --email", async () => {
    const result = await login(
      { registrar: REGISTRAR, token: "tok", email: "a@b.com", interactive: false },
      tmp.env,
    );

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("INVALID_FLAGS");
    }
  });

  test("rejects --token combined with --google", async () => {
    const result = await login(
      { registrar: REGISTRAR, token: "tok", google: true, interactive: false },
      tmp.env,
    );

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("INVALID_FLAGS");
    }
  });

  test("rejects --google in non-interactive mode", async () => {
    const result = await login({ registrar: REGISTRAR, google: true, interactive: false }, tmp.env);

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("NON_INTERACTIVE_REFUSED");
    }
  });

  test("rejects --no-localhost without --google", async () => {
    const result = await login(
      { registrar: REGISTRAR, token: "tok", noLocalhost: true, interactive: false },
      tmp.env,
    );

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("INVALID_FLAGS");
    }
  });
});

describe("login — non-interactive network errors", () => {
  test("returns NETWORK_ERROR when auth config endpoint fails", async () => {
    const fetcher: Fetcher = async () => {
      throw new Error("connection refused");
    };

    const result = await login(
      { registrar: REGISTRAR, email: "a@b.com", password: "p", interactive: false },
      tmp.env,
      { fetcher },
    );

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("NETWORK_ERROR");
    }
  });
});
