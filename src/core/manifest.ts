import semver from "semver";
import { z } from "zod";

export const UNIT_TYPES = ["skillset", "skill", "subagent"] as const;

export type UnitType = (typeof UNIT_TYPES)[number];

/**
 * An exact semver version, used both for a unit's own version and for dependency floors.
 *
 * `semver.valid()` alone is not a strict enough gate: it returns a truthy *normalised* string for
 * `v1.2.0`, `" 1.2.0 "` and `1.2.3+build`, which would silently rewrite what the author wrote.
 * Comparing for identity is what actually rejects them.
 */
const exactVersion = z.string().refine((value) => semver.valid(value) === value, {
  error: (issue) =>
    `must be an exact version like "1.2.0", but received ${JSON.stringify(issue.input)}; ` +
    `ranges such as "^1.0.0" or ">=1.0.0" and "v" prefixes are not accepted`,
});

const dependencyFloors = z.record(z.string(), exactVersion);

const manifestSchema = z.strictObject({
  name: z.string().min(1),
  version: exactVersion,
  type: z.enum(UNIT_TYPES),
  description: z.string().optional(),
  owner: z.string().optional(),
  license: z.string().optional(),
  keywords: z.array(z.string()).optional(),
  dependencies: z
    .strictObject({
      skills: dependencyFloors.optional(),
      agents: dependencyFloors.optional(),
    })
    .optional(),
  scripts: z.array(z.string()).optional(),
});

export type Manifest = z.infer<typeof manifestSchema>;

export type ParseResult = { ok: true; value: Manifest } | { ok: false; message: string };

export const parseManifest = (input: unknown): ParseResult => {
  const result = manifestSchema.safeParse(input);
  if (result.success) {
    return { ok: true, value: result.data };
  }
  return { ok: false, message: z.prettifyError(result.error) };
};

/** Why a manifest's scripts are not allowed, or null: only a skill may carry scripts. */
export const scriptsProblem = (manifest: Manifest): string | null =>
  manifest.type !== "skill" && (manifest.scripts?.length ?? 0) > 0
    ? `scripts are only allowed on a skill, not on a ${manifest.type}`
    : null;
