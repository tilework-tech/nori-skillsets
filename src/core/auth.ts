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

export type MintResult =
  | { ok: true; token: string }
  | { ok: false; code: "NETWORK_ERROR" | "AUTH_FAILED"; message: string };

export const mintApiKey = async (
  registrar: string,
  idToken: string,
  name: string,
  fetcher: Fetcher = fetch,
): Promise<MintResult> => {
  const url = `${registrar}/api/auth/cli-key`;
  let response: Response;
  try {
    response = await fetcher(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ idToken, name }),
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

  const body = (await response.json()) as { token: string };
  return { ok: true, token: body.token };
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
