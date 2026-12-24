import http from "node:http";
import crypto from "node:crypto";

import type { Fetcher } from "./registrar.js";

export type GoogleAuthResult = { ok: true; idToken: string } | { ok: false; message: string };

const GOOGLE_OAUTH_CLIENT_ID =
  "1046339417754-dn4p3caj8m66h82n05pdsl0jkl5em2ck.apps.googleusercontent.com";
const GOOGLE_OAUTH_CLIENT_SECRET = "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";

const GOOGLE_OAUTH_WEB_CLIENT_ID =
  "1046339417754-bqp33v6rk0fii37pf84cqj0ptp5jfjrs.apps.googleusercontent.com";

const OAUTH_SCOPES = "openid email profile";
const OAUTH_TIMEOUT_MS = 120_000;

export const findAvailablePort = async (start = 9876): Promise<number> => {
  for (let port = start; port < start + 10; port++) {
    const available = await new Promise<boolean>((resolve) => {
      const server = http.createServer();
      server.once("error", () => resolve(false));
      server.listen(port, "127.0.0.1", () => {
        server.close(() => resolve(true));
      });
    });
    if (available) return port;
  }
  throw new Error("no available port found in range");
};

export const googleAuthLocalhost = async (fetcher: Fetcher = fetch): Promise<GoogleAuthResult> => {
  const port = await findAvailablePort();
  const redirectUri = `http://localhost:${port}`;
  const state = crypto.randomBytes(16).toString("hex");

  const authUrl = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  authUrl.searchParams.set("client_id", GOOGLE_OAUTH_CLIENT_ID);
  authUrl.searchParams.set("redirect_uri", redirectUri);
  authUrl.searchParams.set("response_type", "code");
  authUrl.searchParams.set("scope", OAUTH_SCOPES);
  authUrl.searchParams.set("access_type", "offline");
  authUrl.searchParams.set("state", state);

  const { default: open } = await import("open");

  return new Promise<GoogleAuthResult>((resolve) => {
    const timeout = setTimeout(() => {
      server.close();
      resolve({ ok: false, message: "Google sign-in timed out after 2 minutes" });
    }, OAUTH_TIMEOUT_MS);

    const server = http.createServer(async (req, res) => {
      const url = new URL(req.url!, `http://localhost:${port}`);
      const code = url.searchParams.get("code");
      const returnedState = url.searchParams.get("state");

      if (!code || returnedState !== state) {
        res.writeHead(400, { "content-type": "text/html" });
        res.end("<html><body>Authentication failed. You can close this tab.</body></html>");
        return;
      }

      res.writeHead(200, { "content-type": "text/html" });
      res.end("<html><body>Authentication successful! You can close this tab.</body></html>");

      clearTimeout(timeout);
      server.close();

      const tokenResult = await exchangeCodeForTokens(code, redirectUri, fetcher);
      resolve(tokenResult);
    });

    server.listen(port, "127.0.0.1", () => {
      open(authUrl.toString()).catch(() => {
        clearTimeout(timeout);
        server.close();
        resolve({ ok: false, message: "failed to open browser" });
      });
    });
  });
};

const exchangeCodeForTokens = async (
  code: string,
  redirectUri: string,
  fetcher: Fetcher,
): Promise<GoogleAuthResult> => {
  const body = new URLSearchParams({
    code,
    client_id: GOOGLE_OAUTH_CLIENT_ID,
    client_secret: GOOGLE_OAUTH_CLIENT_SECRET,
    redirect_uri: redirectUri,
    grant_type: "authorization_code",
  });

  let response: Response;
  try {
    response = await fetcher("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: body.toString(),
    });
  } catch (err) {
    return { ok: false, message: `token exchange failed: ${(err as Error).message}` };
  }

  if (!response.ok) {
    return { ok: false, message: `token exchange returned HTTP ${response.status}` };
  }

  const tokens = (await response.json()) as { id_token?: string };
  if (!tokens.id_token) {
    return { ok: false, message: "no id_token in token exchange response" };
  }

  return { ok: true, idToken: tokens.id_token };
};

export const googleAuthHeadless = async (): Promise<GoogleAuthResult> => {
  const authUrl = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  authUrl.searchParams.set("client_id", GOOGLE_OAUTH_WEB_CLIENT_ID);
  authUrl.searchParams.set("redirect_uri", "urn:ietf:wg:oauth:2.0:oob");
  authUrl.searchParams.set("response_type", "id_token");
  authUrl.searchParams.set("scope", OAUTH_SCOPES);
  authUrl.searchParams.set("nonce", crypto.randomBytes(16).toString("hex"));

  const prompts = await import("@clack/prompts");

  prompts.log.info(`Open this URL in a browser:\n\n  ${authUrl.toString()}\n`);

  const idToken = await prompts.text({
    message: "Paste the ID token you received:",
    validate: (value: string | undefined) => {
      if (!value || value.trim().length === 0) return "token is required";
      return undefined;
    },
  });

  if (prompts.isCancel(idToken)) {
    return { ok: false, message: "cancelled" };
  }

  return { ok: true, idToken: idToken as string };
};
