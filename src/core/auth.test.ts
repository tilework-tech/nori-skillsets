import { describe, expect, test } from "vitest";

import { checkAccess, exchangeSession, fetchAuthConfig, revokeSession } from "./auth.js";
import type { Fetcher } from "./registrar.js";

const REGISTRAR = "https://r.example.com";

const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

const networkError = (): Fetcher => () => Promise.reject(new Error("connection refused"));

describe("fetchAuthConfig", () => {
  test("returns Firebase config when the server responds with one", async () => {
    const config = { apiKey: "key", authDomain: "d.firebaseapp.com", projectId: "p", appId: "a" };
    let calledUrl: string | undefined;
    const fetcher: Fetcher = async (url) => {
      calledUrl = url;
      return jsonResponse({ enabled: true, firebase: config });
    };

    const result = await fetchAuthConfig(REGISTRAR, fetcher);

    expect(calledUrl).toBe(`${REGISTRAR}/api/auth/config`);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.enabled).toBe(true);
      expect(result.firebase).toEqual(config);
    }
  });

  test("returns enabled false when Firebase is not configured", async () => {
    let called = false;
    const fetcher: Fetcher = async () => {
      called = true;
      return jsonResponse({ enabled: false });
    };

    const result = await fetchAuthConfig(REGISTRAR, fetcher);

    expect(called).toBe(true);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.enabled).toBe(false);
      expect(result.firebase).toBeUndefined();
    }
  });

  test("returns a network error on fetch failure", async () => {
    const result = await fetchAuthConfig(REGISTRAR, networkError());

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("NETWORK_ERROR");
    }
  });

  test("returns a network error on non-200 response", async () => {
    const fetcher: Fetcher = async () => jsonResponse({ error: "bad" }, 500);

    const result = await fetchAuthConfig(REGISTRAR, fetcher);

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("NETWORK_ERROR");
    }
  });
});

describe("exchangeSession", () => {
  test("sends the idToken and returns the user on success", async () => {
    let capturedBody: unknown;
    const fetcher: Fetcher = async (url, init) => {
      expect(url).toBe(`${REGISTRAR}/api/auth/session`);
      capturedBody = JSON.parse(init?.body as string);
      return jsonResponse({ user: "alice@example.com", session: true });
    };

    const result = await exchangeSession(REGISTRAR, "firebase-id-token", fetcher);

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.user).toBe("alice@example.com");
    }
    expect(capturedBody).toEqual({ idToken: "firebase-id-token" });
  });

  test("returns AUTH_FAILED on 401", async () => {
    const fetcher: Fetcher = async () => jsonResponse({ error: "unauthorized" }, 401);

    const result = await exchangeSession(REGISTRAR, "bad-token", fetcher);

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("AUTH_FAILED");
    }
  });

  test("returns NETWORK_ERROR on fetch failure", async () => {
    const result = await exchangeSession(REGISTRAR, "tok", networkError());

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("NETWORK_ERROR");
    }
  });
});

describe("checkAccess", () => {
  test("sends a Bearer token and returns access info", async () => {
    let capturedAuth: string | undefined;
    const fetcher: Fetcher = async (_url, init) => {
      capturedAuth = (init?.headers as Record<string, string>)?.authorization;
      return jsonResponse({ organizations: ["org1"], isAdmin: true });
    };

    const result = await checkAccess(REGISTRAR, "my-token", fetcher);

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.access.organizations).toEqual(["org1"]);
      expect(result.access.isAdmin).toBe(true);
    }
    expect(capturedAuth).toBe("Bearer my-token");
  });

  test("returns AUTH_FAILED on 403", async () => {
    const fetcher: Fetcher = async () => jsonResponse({ error: "forbidden" }, 403);

    const result = await checkAccess(REGISTRAR, "tok", fetcher);

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("AUTH_FAILED");
    }
  });

  test("returns NETWORK_ERROR on fetch failure", async () => {
    const result = await checkAccess(REGISTRAR, "tok", networkError());

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("NETWORK_ERROR");
    }
  });
});

describe("revokeSession", () => {
  test("sends a Bearer token via POST and returns ok on success", async () => {
    let capturedUrl: string | undefined;
    let capturedMethod: string | undefined;
    let capturedAuth: string | undefined;
    const fetcher: Fetcher = async (url, init) => {
      capturedUrl = url;
      capturedMethod = init?.method;
      capturedAuth = (init?.headers as Record<string, string>)?.authorization;
      return jsonResponse({ ok: true });
    };

    const result = await revokeSession(REGISTRAR, "my-token", fetcher);

    expect(capturedUrl).toBe(`${REGISTRAR}/api/auth/logout`);
    expect(capturedMethod).toBe("POST");
    expect(capturedAuth).toBe("Bearer my-token");
    expect(result.ok).toBe(true);
  });

  test("returns AUTH_FAILED on 401", async () => {
    const fetcher: Fetcher = async () => jsonResponse({ error: "unauthorized" }, 401);

    const result = await revokeSession(REGISTRAR, "bad-token", fetcher);

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("AUTH_FAILED");
    }
  });

  test("returns NETWORK_ERROR on fetch failure", async () => {
    const result = await revokeSession(REGISTRAR, "tok", networkError());

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("NETWORK_ERROR");
    }
  });
});
