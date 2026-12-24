import { describe, expect, test } from "vitest";

import { extractOrgIdFromApiToken, isValidApiToken } from "./apiToken.js";

const VALID_HEX = "a".repeat(64);

describe("isValidApiToken", () => {
  test("accepts a well-formed token", () => {
    expect(isValidApiToken(`nori_myorg_${VALID_HEX}`)).toBe(true);
  });

  test("accepts a token with hyphens in the org id", () => {
    expect(isValidApiToken(`nori_my-org-name_${VALID_HEX}`)).toBe(true);
  });

  test("rejects an empty string", () => {
    expect(isValidApiToken("")).toBe(false);
  });

  test("rejects a token with the wrong prefix", () => {
    expect(isValidApiToken(`api_myorg_${VALID_HEX}`)).toBe(false);
  });

  test("rejects a token with fewer than 64 hex characters", () => {
    expect(isValidApiToken(`nori_myorg_${"a".repeat(32)}`)).toBe(false);
  });

  test("rejects a token with more than 64 hex characters", () => {
    expect(isValidApiToken(`nori_myorg_${"a".repeat(65)}`)).toBe(false);
  });

  test("rejects a token with non-hex characters in the secret", () => {
    expect(isValidApiToken(`nori_myorg_${"g".repeat(64)}`)).toBe(false);
  });

  test("rejects a token missing the org id segment", () => {
    expect(isValidApiToken(`nori_${VALID_HEX}`)).toBe(false);
  });

  test("rejects a token with uppercase org id", () => {
    expect(isValidApiToken(`nori_MyOrg_${VALID_HEX}`)).toBe(false);
  });
});

describe("extractOrgIdFromApiToken", () => {
  test("extracts the org id from a valid token", () => {
    expect(extractOrgIdFromApiToken(`nori_my-org_${VALID_HEX}`)).toBe("my-org");
  });

  test("returns null for an invalid token", () => {
    expect(extractOrgIdFromApiToken("not-a-token")).toBeNull();
  });

  test("returns null for an empty string", () => {
    expect(extractOrgIdFromApiToken("")).toBeNull();
  });
});
