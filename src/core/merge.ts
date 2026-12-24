import { hashText } from "./digest.js";

/**
 * Overwrites the managed keys in an existing JSON object, leaving every other key untouched.
 *
 * Spec §6.3: nori-skillsets manages specific top-level keys in a shared JSON file while preserving all
 * user-owned keys. The return is a new object — the input is not mutated.
 */
export const mergeKeys = (
  existing: Record<string, unknown>,
  managed: Record<string, unknown>,
): Record<string, unknown> => ({ ...existing, ...managed });

/**
 * A stable hash of one JSON value, for drift detection on managed keys.
 *
 * The value is serialized with sorted keys so that object property order — which JSON does not
 * guarantee — does not cause false drift.
 */
export const hashKeyValue = (value: unknown): string =>
  hashText(
    JSON.stringify(value, (_key, val) => {
      if (val !== null && typeof val === "object" && !Array.isArray(val)) {
        return Object.fromEntries(Object.entries(val).sort(([a], [b]) => a.localeCompare(b)));
      }
      return val;
    }),
  );
