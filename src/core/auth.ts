import type { Fetcher } from "./registrar.js";

export type FirebaseConfig = {
  apiKey: string;
  authDomain: string;
  projectId: string;
  appId: string;
};

export type AuthConfigResult =
  | { ok: true; enabled: boolean; firebase?: FirebaseConfig }
  | { ok: false; code: "NETWORK_ERROR"; message: string };

export const fetchAuthConfig = async (
  registrar: string,
  fetcher: Fetcher = fetch,
): Promise<AuthConfigResult> => {
  const url = `${registrar}/api/auth/config`;
  let response: Response;
  try {
    response = await fetcher(url);
  } catch (err) {
    return {
      ok: false,
      code: "NETWORK_ERROR",
      message: `network error fetching ${url}: ${(err as Error).message}`,
    };
  }

  if (!response.ok) {
    return {
      ok: false,
      code: "NETWORK_ERROR",
      message: `${url} responded with HTTP ${response.status}`,
    };
  }

  const body = (await response.json()) as { enabled: boolean; firebase?: FirebaseConfig };
  return {
    ok: true,
    enabled: body.enabled,
    firebase: body.firebase,
  };
};

export type SessionResult =
  | { ok: true; user: string }
  | { ok: false; code: "NETWORK_ERROR" | "AUTH_FAILED"; message: string };

export const exchangeSession = async (
  registrar: string,
  idToken: string,
  fetcher: Fetcher = fetch,
): Promise<SessionResult> => {
  const url = `${registrar}/api/auth/session`;
  let response: Response;
  try {
    response = await fetcher(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ idToken }),
    });
  } catch (err) {
    return {
      ok: false,
      code: "NETWORK_ERROR",
      message: `network error calling ${url}: ${(err as Error).message}`,
    };
  }

  if (response.status === 401 || response.status === 403) {
    return {
      ok: false,
      code: "AUTH_FAILED",
      message: `authentication failed (HTTP ${response.status})`,
    };
  }

  if (!response.ok) {
    return {
      ok: false,
      code: "NETWORK_ERROR",
      message: `${url} responded with HTTP ${response.status}`,
    };
  }

  const body = (await response.json()) as { user: string };
  return { ok: true, user: body.user };
};

export type AccessInfo = {
  organizations: string[];
  isAdmin: boolean;
};

export type CheckAccessResult =
  | { ok: true; access: AccessInfo }
  | { ok: false; code: "NETWORK_ERROR" | "AUTH_FAILED"; message: string };

export const checkAccess = async (
  registrar: string,
  token: string,
  fetcher: Fetcher = fetch,
): Promise<CheckAccessResult> => {
  const url = `${registrar}/api/auth/check-access`;
  let response: Response;
  try {
    response = await fetcher(url, {
      headers: { authorization: `Bearer ${token}` },
    });
  } catch (err) {
    return {
      ok: false,
      code: "NETWORK_ERROR",
      message: `network error fetching ${url}: ${(err as Error).message}`,
    };
  }

  if (response.status === 401 || response.status === 403) {
    return {
      ok: false,
      code: "AUTH_FAILED",
      message: `access check failed (HTTP ${response.status})`,
    };
  }

  if (!response.ok) {
    return {
      ok: false,
      code: "NETWORK_ERROR",
      message: `${url} responded with HTTP ${response.status}`,
    };
  }

  const body = (await response.json()) as AccessInfo;
  return { ok: true, access: { organizations: body.organizations, isAdmin: body.isAdmin } };
};

export type RevokeSessionResult =
  { ok: true } | { ok: false; code: "NETWORK_ERROR" | "AUTH_FAILED"; message: string };

export const revokeSession = async (
  registrar: string,
  token: string,
  fetcher: Fetcher = fetch,
): Promise<RevokeSessionResult> => {
  const url = `${registrar}/api/auth/logout`;
  let response: Response;
  try {
    response = await fetcher(url, {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
    });
  } catch (err) {
    return {
      ok: false,
      code: "NETWORK_ERROR",
      message: `network error calling ${url}: ${(err as Error).message}`,
    };
  }

  if (response.status === 401 || response.status === 403) {
    return {
      ok: false,
      code: "AUTH_FAILED",
      message: `session revocation failed (HTTP ${response.status})`,
    };
  }

  if (!response.ok) {
    return {
      ok: false,
      code: "NETWORK_ERROR",
      message: `${url} responded with HTTP ${response.status}`,
    };
  }

  return { ok: true };
};
