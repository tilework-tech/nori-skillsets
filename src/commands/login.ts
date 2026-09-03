import { saveCredentials } from "../core/credentials.js";
import { isValidApiToken } from "../core/apiToken.js";
import { credentialsPath } from "../core/paths.js";
import { fetchAuthConfig, exchangeSession, type FirebaseConfig } from "../core/auth.js";
import { firebaseEmailLogin, firebaseGoogleLogin } from "../core/firebase.js";
import { googleAuthLocalhost, googleAuthHeadless } from "../core/googleAuth.js";
import { isHeadlessEnvironment } from "../core/interactivity.js";
import type { Fetcher } from "../core/registrar.js";
import type { GoogleAuthResult } from "../core/googleAuth.js";

export type LoginOptions = {
  registrar?: string;
  token?: string;
  email?: string;
  password?: string;
  google?: boolean;
  noLocalhost?: boolean;
  interactive: boolean;
};

export type LoginFailureCode =
  | "MISSING_REGISTRAR"
  | "INVALID_FLAGS"
  | "INVALID_API_TOKEN"
  | "NON_INTERACTIVE_REFUSED"
  | "AUTH_FAILED"
  | "NETWORK_ERROR"
  | "CANCELLED"
  | "CREDENTIALS_ERROR";

export type LoginResult =
  | { ok: true; registrar: string; method: string; path: string }
  | { ok: false; code: LoginFailureCode; message: string };

export type LoginDeps = {
  fetcher?: Fetcher;
  emailSignIn?: (config: FirebaseConfig, email: string, password: string) => Promise<string>;
  googleSignIn?: (headless: boolean, fetcher: Fetcher) => Promise<GoogleAuthResult>;
};

export const login = async (
  options: LoginOptions,
  env: NodeJS.ProcessEnv = process.env,
  deps?: LoginDeps,
): Promise<LoginResult> => {
  const fetcher = deps?.fetcher ?? fetch;

  if (options.interactive) {
    return interactiveLogin(options, env, fetcher, deps);
  }
  return nonInteractiveLogin(options, env, fetcher, deps);
};

const nonInteractiveLogin = async (
  options: LoginOptions,
  env: NodeJS.ProcessEnv,
  fetcher: Fetcher,
  deps?: LoginDeps,
): Promise<LoginResult> => {
  if (!options.registrar) {
    return {
      ok: false,
      code: "MISSING_REGISTRAR",
      message: "--registrar is required in non-interactive mode",
    };
  }

  const flagError = validateFlags(options);
  if (flagError) return flagError;

  if (options.token) {
    return storeApiToken(options.registrar, options.token, env);
  }

  if (options.email && options.password) {
    return emailPasswordLogin(
      options.registrar,
      options.email,
      options.password,
      env,
      fetcher,
      deps,
    );
  }

  return {
    ok: false,
    code: "INVALID_FLAGS",
    message: "non-interactive login requires --token or both --email and --password",
  };
};

const validateFlags = (options: LoginOptions): LoginResult | null => {
  if (options.token && (options.email || options.password || options.google)) {
    return {
      ok: false,
      code: "INVALID_FLAGS",
      message: "--token cannot be combined with --email, --password, or --google",
    };
  }

  if (options.noLocalhost && !options.google) {
    return {
      ok: false,
      code: "INVALID_FLAGS",
      message: "--no-localhost only applies to --google authentication",
    };
  }

  if ((options.email && !options.password) || (!options.email && options.password)) {
    return {
      ok: false,
      code: "INVALID_FLAGS",
      message: "--email and --password must be used together",
    };
  }

  if (options.google && !options.interactive) {
    return {
      ok: false,
      code: "NON_INTERACTIVE_REFUSED",
      message:
        "Google SSO requires an interactive terminal; remove --non-interactive or use --token instead",
    };
  }

  return null;
};

const emailPasswordLogin = async (
  registrar: string,
  email: string,
  password: string,
  env: NodeJS.ProcessEnv,
  fetcher: Fetcher,
  deps?: LoginDeps,
): Promise<LoginResult> => {
  const configResult = await fetchAuthConfig(registrar, fetcher);
  if (!configResult.ok) {
    return { ok: false, code: "NETWORK_ERROR", message: configResult.message };
  }
  if (!configResult.enabled || !configResult.firebase) {
    return {
      ok: false,
      code: "AUTH_FAILED",
      message: "Firebase authentication is not enabled on this registrar",
    };
  }

  const signIn = deps?.emailSignIn ?? firebaseEmailLogin;
  let idToken: string;
  try {
    idToken = await signIn(configResult.firebase, email, password);
  } catch (err) {
    return {
      ok: false,
      code: "AUTH_FAILED",
      message: `authentication failed: ${(err as Error).message}`,
    };
  }

  const session = await exchangeSession(registrar, idToken, fetcher);
  if (!session.ok) {
    return {
      ok: false,
      code: session.code === "AUTH_FAILED" ? "AUTH_FAILED" : "NETWORK_ERROR",
      message: session.message,
    };
  }

  return storeCredentials(registrar, idToken, "email", env);
};

const googleLogin = async (
  registrar: string,
  noLocalhost: boolean,
  env: NodeJS.ProcessEnv,
  fetcher: Fetcher,
  firebaseConfig: FirebaseConfig,
  deps?: LoginDeps,
): Promise<LoginResult> => {
  const signIn = deps?.googleSignIn;
  let googleResult: GoogleAuthResult;

  if (signIn) {
    googleResult = await signIn(noLocalhost || isHeadlessEnvironment(env), fetcher);
  } else if (noLocalhost || isHeadlessEnvironment(env)) {
    googleResult = await googleAuthHeadless();
  } else {
    googleResult = await googleAuthLocalhost(fetcher);
  }

  if (!googleResult.ok) {
    if (googleResult.message === "cancelled") {
      return { ok: false, code: "CANCELLED", message: "login cancelled" };
    }
    return { ok: false, code: "AUTH_FAILED", message: googleResult.message };
  }

  let idToken: string;
  try {
    idToken = await firebaseGoogleLogin(firebaseConfig, googleResult.idToken);
  } catch (err) {
    return {
      ok: false,
      code: "AUTH_FAILED",
      message: `Google authentication failed: ${(err as Error).message}`,
    };
  }

  const session = await exchangeSession(registrar, idToken, fetcher);
  if (!session.ok) {
    return {
      ok: false,
      code: session.code === "AUTH_FAILED" ? "AUTH_FAILED" : "NETWORK_ERROR",
      message: session.message,
    };
  }

  return storeCredentials(registrar, idToken, "google", env);
};

const interactiveLogin = async (
  options: LoginOptions,
  env: NodeJS.ProcessEnv,
  fetcher: Fetcher,
  deps?: LoginDeps,
): Promise<LoginResult> => {
  const flagError = validateFlags(options);
  if (flagError) return flagError;

  const prompts = await import("@clack/prompts");

  prompts.intro("Login to Nori Skillsets");

  const registrar =
    options.registrar ??
    (await (async () => {
      const value = await prompts.text({
        message: "Registrar URL",
        placeholder: "https://your-org.noriskillsets.dev",
        validate: (v: string | undefined) => {
          if (!v || v.trim().length === 0) return "registrar URL is required";
          return undefined;
        },
      });
      if (prompts.isCancel(value)) return null;
      return value as string;
    })());

  if (!registrar) {
    prompts.cancel("login cancelled");
    return { ok: false, code: "CANCELLED", message: "login cancelled" };
  }

  if (options.token) {
    const result = await storeApiToken(registrar, options.token, env);
    prompts.outro(result.ok ? `Logged in to ${registrar}` : result.message);
    return result;
  }

  const configResult = await fetchAuthConfig(registrar, fetcher);
  if (!configResult.ok) {
    prompts.cancel(configResult.message);
    return { ok: false, code: "NETWORK_ERROR", message: configResult.message };
  }

  if (options.email && options.password) {
    const result = await emailPasswordLogin(
      registrar,
      options.email,
      options.password,
      env,
      fetcher,
      deps,
    );
    prompts.outro(result.ok ? `Logged in to ${registrar}` : result.message);
    return result;
  }

  if (options.google) {
    if (!configResult.enabled || !configResult.firebase) {
      const msg = "Firebase authentication is not enabled on this registrar";
      prompts.cancel(msg);
      return { ok: false, code: "AUTH_FAILED", message: msg };
    }
    const result = await googleLogin(
      registrar,
      !!options.noLocalhost,
      env,
      fetcher,
      configResult.firebase,
      deps,
    );
    if (result.ok) prompts.outro(`Logged in to ${registrar}`);
    return result;
  }

  const method = await prompts.select({
    message: "Authentication method",
    options: [
      ...(configResult.enabled && configResult.firebase
        ? [
            { value: "google" as const, label: "Google SSO" },
            { value: "email" as const, label: "Email / Password" },
          ]
        : []),
      { value: "token" as const, label: "API Token" },
    ],
  });

  if (prompts.isCancel(method)) {
    prompts.cancel("login cancelled");
    return { ok: false, code: "CANCELLED", message: "login cancelled" };
  }

  if (method === "token") {
    const token = await prompts.password({ message: "API Token" });
    if (prompts.isCancel(token)) {
      prompts.cancel("login cancelled");
      return { ok: false, code: "CANCELLED", message: "login cancelled" };
    }
    const result = await storeApiToken(registrar, token as string, env);
    prompts.outro(result.ok ? `Logged in to ${registrar}` : result.message);
    return result;
  }

  if (method === "email") {
    const email = await prompts.text({ message: "Email" });
    if (prompts.isCancel(email)) {
      prompts.cancel("login cancelled");
      return { ok: false, code: "CANCELLED", message: "login cancelled" };
    }
    const password = await prompts.password({ message: "Password" });
    if (prompts.isCancel(password)) {
      prompts.cancel("login cancelled");
      return { ok: false, code: "CANCELLED", message: "login cancelled" };
    }
    const result = await emailPasswordLogin(
      registrar,
      email as string,
      password as string,
      env,
      fetcher,
      deps,
    );
    prompts.outro(result.ok ? `Logged in to ${registrar}` : result.message);
    return result;
  }

  if (method === "google" && configResult.firebase) {
    const result = await googleLogin(
      registrar,
      !!options.noLocalhost,
      env,
      fetcher,
      configResult.firebase,
      deps,
    );
    if (result.ok) prompts.outro(`Logged in to ${registrar}`);
    return result;
  }

  return { ok: false, code: "INVALID_FLAGS", message: "unexpected auth method" };
};

const storeApiToken = async (
  registrar: string,
  token: string,
  env: NodeJS.ProcessEnv,
): Promise<LoginResult> => {
  if (!isValidApiToken(token)) {
    return {
      ok: false,
      code: "INVALID_API_TOKEN",
      message: "--token must be a nori_ API key (format: nori_<org>_<64 hex chars>)",
    };
  }
  return storeCredentials(registrar, token, "token", env);
};

const storeCredentials = async (
  registrar: string,
  token: string,
  method: string,
  env: NodeJS.ProcessEnv,
): Promise<LoginResult> => {
  const file = credentialsPath(env);
  try {
    await saveCredentials({ registrar, token }, env);
  } catch (err) {
    return {
      ok: false,
      code: "CREDENTIALS_ERROR",
      message: `failed to save credentials: ${(err as Error).message}`,
    };
  }
  return { ok: true, registrar, method, path: file };
};
