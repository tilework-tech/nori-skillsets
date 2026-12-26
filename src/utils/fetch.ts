/**
 * Network utilities for proxy support and error handling
 *
 * This module provides:
 * - Proxy initialization using undici's EnvHttpProxyAgent
 * - Custom error classes for distinguishing network vs API errors
 * - Error formatting utilities for helpful user-facing messages
 */

import { EnvHttpProxyAgent, setGlobalDispatcher } from "undici";

/**
 * Custom error class for network-related failures
 * Distinguishes between network connectivity issues and API errors
 */
export class NetworkError extends Error {
  readonly code: string;
  readonly isNetworkError = true;

  constructor(message: string, code: string) {
    super(message);
    this.name = "NetworkError";
    this.code = code;
  }
}

/**
 * Custom error class for API-related failures (HTTP errors)
 */
export class ApiError extends Error {
  readonly statusCode: number;
  readonly isApiError = true;

  constructor(message: string, statusCode: number) {
    super(message);
    this.name = "ApiError";
    this.statusCode = statusCode;
  }
}

/**
 * Error code the registrar returns (with HTTP 410) when an organization has
 * moved to skillsets v2 and no longer accepts v1 content uploads
 */
export const V1_UPLOADS_REFUSED_CODE = "V1_UPLOADS_REFUSED";

/**
 * Thrown when the registrar refuses a v1 upload because the organization
 * uses skillsets v2. Carries the org's registrar-v2 URL when the server
 * knows it.
 */
export class V1UploadsRefusedError extends ApiError {
  readonly v2RegistrarUrl: string | null;
  readonly isV1UploadsRefusedError = true;

  constructor(args: { message: string; v2RegistrarUrl?: string | null }) {
    const { message, v2RegistrarUrl } = args;
    super(message, 410);
    this.name = "V1UploadsRefusedError";
    this.v2RegistrarUrl = v2RegistrarUrl ?? null;
  }
}

/**
 * Type guard for V1UploadsRefusedError
 * @param error - The error to check
 *
 * @returns True if the error is a V1UploadsRefusedError
 */
export const isV1UploadsRefusedError = (
  error: unknown,
): error is V1UploadsRefusedError => {
  return (
    error instanceof V1UploadsRefusedError ||
    (error as V1UploadsRefusedError)?.isV1UploadsRefusedError === true
  );
};

/**
 * Build the user-facing message for a refused v1 upload: the server's
 * explanation plus where to publish instead. Skillsets can be published from a
 * Nori session machine; shared skills are released only in registrar-v2.
 * @param args - The function arguments
 * @param args.kind - What the user tried to upload
 * @param args.name - Name of the skill or skillset, without its org
 * @param args.error - The server's error text
 * @param args.v2RegistrarUrl - The organization's registrar-v2 URL, if known
 *
 * @returns The message to print
 */
export const formatV1UploadsRefusedMessage = (args: {
  kind: "skill" | "skillset";
  name: string;
  error: string;
  v2RegistrarUrl?: string | null;
}): string => {
  const { kind, name, error, v2RegistrarUrl } = args;
  const destination = v2RegistrarUrl ?? "the organization's registrar-v2";
  if (kind === "skill") {
    return (
      `${error}\n` +
      "This organization uses skillsets v2. " +
      `Edit and publish the skill "${name}" in ${destination}.\n` +
      "If only one skillset contains the skill, edit that skillset's copy " +
      "and publish the skillset."
    );
  }
  return (
    `${error}\n` +
    "This organization uses skillsets v2. On a Nori session machine, an org " +
    "admin can publish the skillset:\n" +
    `  1. nori-sessions skillsets pull --name ${name} --dir <new-folder>\n` +
    "     (skip this step if the skillset is not in v2 yet)\n" +
    "  2. Apply your changes in <new-folder>.\n" +
    `  3. nori-sessions skillsets publish --name ${name} --dir <new-folder>\n` +
    "For the org `sessions` skillset in ~/org/sessions, run " +
    "`nori-sessions-upload.sh`.\n" +
    `Elsewhere, edit and publish in ${destination}.`
  );
};

/**
 * Resolution action for skill conflicts
 * Must match SkillResolutionAction in registrar.ts
 */
export type SkillResolutionAction =
  | "cancel"
  | "namespace"
  | "updateVersion"
  | "link";

/**
 * One entry in a conflict's per-file change list.
 *
 * Emitted by the registrar on 409 responses so callers can display which files
 * in a skill/subagent bundle would be discarded or overwritten. Paths are
 * normalized (no leading './') and exclude metadata files (nori.json,
 * .nori-version) to match the content-hash contract.
 *
 * existingContent is only present for non-binary modified/removed entries
 * within the per-file (500KB) and aggregate (5MB) server-side caps. When the
 * server truncates or skips the content, existingTruncated is set.
 */
export type FileChange = {
  path: string;
  status: "added" | "modified" | "removed";
  isBinary: boolean;
  existingContent?: string;
  existingTruncated?: boolean;
};

/**
 * Conflict information for a single skill (used in SkillCollisionError)
 */
export type SkillConflictInfo = {
  skillId: string;
  exists: boolean;
  canPublish: boolean;
  latestVersion?: string | null;
  owner?: string | null;
  availableActions: Array<SkillResolutionAction>;
  contentUnchanged?: boolean | null;
  existingSkillMd?: string | null;
  /**
   * Per-file change list (added/modified/removed) between upload and existing
   * latest version. Optional for backwards compatibility with pre-#331
   * registrar instances.
   */
  fileChanges?: ReadonlyArray<FileChange> | null;
};

/**
 * Custom error class for skill collision errors during skillset upload
 * Thrown when inline skills in a skillset conflict with existing registry skills
 */
export class SkillCollisionError extends Error {
  readonly conflicts: Array<SkillConflictInfo>;
  readonly requiresVersions: boolean;
  readonly isSkillCollisionError = true;

  constructor(args: {
    message: string;
    conflicts: Array<SkillConflictInfo>;
    requiresVersions?: boolean | null;
  }) {
    const { message, conflicts, requiresVersions } = args;
    super(message);
    this.name = "SkillCollisionError";
    this.conflicts = conflicts;
    this.requiresVersions = requiresVersions ?? false;
  }
}

/**
 * Get the proxy URL from environment variables (for error messages)
 *
 * @returns The proxy URL or null if no proxy is configured
 */
export const getProxyUrl = (): string | null => {
  return (
    process.env.HTTPS_PROXY ||
    process.env.https_proxy ||
    process.env.HTTP_PROXY ||
    process.env.http_proxy ||
    null
  );
};

/**
 * Initialize proxy support for all fetch requests
 *
 * This sets up a global dispatcher using undici's EnvHttpProxyAgent which
 * automatically handles:
 * - HTTPS_PROXY / https_proxy
 * - HTTP_PROXY / http_proxy
 * - NO_PROXY / no_proxy
 *
 * Should be called once at application startup.
 */
export const initializeProxySupport = (): void => {
  const agent = new EnvHttpProxyAgent();
  setGlobalDispatcher(agent);
};

/**
 * Format a network error with helpful context
 *
 * @param args - The function arguments
 * @param args.error - The original error
 * @param args.url - The URL that was being fetched
 *
 * @returns A NetworkError with helpful message
 */
export const formatNetworkError = (args: {
  error: Error;
  url: string;
}): NetworkError => {
  const { error, url } = args;
  const proxyUrl = getProxyUrl();

  const errorCode =
    (error as NodeJS.ErrnoException).code ||
    (error.cause as NodeJS.ErrnoException | undefined)?.code ||
    "UNKNOWN";

  let message: string;
  let hostname: string;

  try {
    hostname = new URL(url).hostname;
  } catch {
    hostname = url;
  }

  switch (errorCode) {
    case "ECONNREFUSED":
      if (proxyUrl != null) {
        message = `Connection refused by proxy server at ${proxyUrl}. Please check your HTTPS_PROXY settings.`;
      } else {
        message = `Connection refused when connecting to ${hostname}. The server may be down.`;
      }
      break;

    case "ECONNRESET":
      message = `Connection was reset. This may indicate a network issue or firewall blocking the request.`;
      break;

    case "ETIMEDOUT":
    case "ESOCKETTIMEDOUT":
      if (proxyUrl != null) {
        message = `Connection timed out through proxy ${proxyUrl}. The proxy may be unreachable.`;
      } else {
        message = `Connection timed out when connecting to ${hostname}. Please check your network connection.`;
      }
      break;

    case "ENOTFOUND":
    case "EAI_AGAIN":
      if (proxyUrl != null) {
        message = `DNS lookup failed for proxy ${proxyUrl}. Please check your HTTPS_PROXY settings.`;
      } else {
        message = `DNS lookup failed for ${hostname}. Please check your network connection.`;
      }
      break;

    case "CERT_HAS_EXPIRED":
    case "UNABLE_TO_VERIFY_LEAF_SIGNATURE":
    case "DEPTH_ZERO_SELF_SIGNED_CERT":
      message = `SSL/TLS certificate error for ${hostname}. This may be a security issue.`;
      break;

    case "ERR_TLS_CERT_ALTNAME_INVALID":
      message = `SSL/TLS certificate hostname mismatch for ${hostname}.`;
      break;

    default:
      if (proxyUrl != null) {
        message = `Network error while connecting through proxy ${proxyUrl}: ${error.message}`;
      } else {
        message = `Network error while connecting to ${hostname}: ${error.message}`;
      }
  }

  return new NetworkError(message, errorCode);
};

/**
 * Check if an error is a skill collision error
 *
 * @param error - The error to check
 *
 * @returns True if the error is a skill collision error
 */
export const isSkillCollisionError = (
  error: unknown,
): error is SkillCollisionError => {
  return (
    error instanceof SkillCollisionError ||
    (error as SkillCollisionError)?.isSkillCollisionError === true
  );
};

/**
 * Resolution action for subagent conflicts
 * Must match SubagentResolutionAction in registrar.ts
 */
export type SubagentResolutionAction =
  | "cancel"
  | "namespace"
  | "updateVersion"
  | "link";

/**
 * Conflict information for a single subagent (used in SubagentCollisionError)
 */
export type SubagentConflictInfo = {
  subagentId: string;
  exists: boolean;
  canPublish: boolean;
  latestVersion?: string | null;
  owner?: string | null;
  availableActions: Array<SubagentResolutionAction>;
  contentUnchanged?: boolean | null;
  existingSubagentMd?: string | null;
  /**
   * Per-file change list (added/modified/removed) between upload and existing
   * latest version. Optional for backwards compatibility with pre-#331
   * registrar instances.
   */
  fileChanges?: ReadonlyArray<FileChange> | null;
};

/**
 * Custom error class for subagent collision errors during skillset upload
 * Thrown when inline subagents in a skillset conflict with existing registry subagents
 */
export class SubagentCollisionError extends Error {
  readonly conflicts: Array<SubagentConflictInfo>;
  readonly requiresVersions: boolean;
  readonly isSubagentCollisionError = true;

  constructor(args: {
    message: string;
    conflicts: Array<SubagentConflictInfo>;
    requiresVersions?: boolean | null;
  }) {
    const { message, conflicts, requiresVersions } = args;
    super(message);
    this.name = "SubagentCollisionError";
    this.conflicts = conflicts;
    this.requiresVersions = requiresVersions ?? false;
  }
}

/**
 * Check if an error is a subagent collision error
 *
 * @param error - The error to check
 *
 * @returns True if the error is a subagent collision error
 */
export const isSubagentCollisionError = (
  error: unknown,
): error is SubagentCollisionError => {
  return (
    error instanceof SubagentCollisionError ||
    (error as SubagentCollisionError)?.isSubagentCollisionError === true
  );
};
