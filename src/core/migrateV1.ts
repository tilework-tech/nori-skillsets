/**
 * Converting an organization's v1 registry content into the v2 repository layout, and planning
 * what a migration run would change in a v2 checkout.
 *
 * Pure: callers hand in the v1 packages (latest versions only), the unit folders the v2 checkout
 * already has, the record of earlier runs, and the checkout's release tags. Nothing here reads the
 * network or the disk, so every rule is testable on fixtures.
 *
 * ```
 * v1 skill      <name>/{nori.json,SKILL.md,...}            -> skills/<name>/      (shared)
 * v1 subagent   <name>/{nori.json,SUBAGENT.md}             -> agents/<name>/      (shared)
 * v1 skillset   nori.json  AGENTS.md|CLAUDE.md             -> skillsets/<name>/nori.json, AGENTS.md
 *               skills/<n>/      inline member               -> skills/<n>/         (member, no nori.json)
 *               subagents/<n>/ | subagents/<n>.md            -> agents/<n>/SUBAGENT.md
 *               slashcommands/*.md                           -> commands/*.md
 *               dependencies.skills / .subagents             -> dependencies.skills / .agents (floors)
 * ```
 */

import { createHash } from "node:crypto";

import semver from "semver";

import { parseManifest } from "./manifest.js";
import { validateUnitName } from "./names.js";
import { TEMPLATE_VARIABLES } from "./template.js";
import { isExecutable, type TarSkip } from "./tar.js";

export type V1Kind = "skillset" | "skill" | "subagent";

/** One v1 package at its latest version, unpacked. */
export type V1Package = {
  kind: V1Kind;
  name: string;
  version: string;
  /** The tarball checksum the v1 registrar reports; recorded so a re-run can tell what changed. */
  sha: string;
  files: Map<string, Buffer>;
  /** Archive entries that were not regular files inside the archive. */
  skipped: Array<TarSkip>;
  /** Why the latest version could not be read from v1 (for example a missing tarball). */
  unreadable?: string;
  /** Git metadata (`.git` files and folders) the v1 upload swept up, removed before converting. */
  gitMetadata?: Array<string>;
};

export type V1Snapshot = {
  skillsets: Array<V1Package>;
  skills: Array<V1Package>;
  subagents: Array<V1Package>;
};

/** A unit folder's files, relative to the folder. */
export type UnitFiles = Map<string, Buffer>;

export type PlanStatus = "create" | "update" | "unchanged" | "cannot-convert" | "skipped";

export type PlanEntry = {
  /** The v2 unit path: `skillsets/<s>`, `skills/<n>` or `agents/<n>`. */
  unit: string;
  v1: { kind: V1Kind; name: string; version: string };
  v1Sha?: string;
  status: PlanStatus;
  /** Why the unit cannot convert or was skipped. */
  reasons: Array<string>;
  /** What converted, but not exactly as it was in v1. */
  warnings: Array<string>;
  /** The converted folder, for every status except `skipped` and a failed conversion. */
  files?: UnitFiles;
};

/** What earlier runs wrote, kept in the v2 repository so a re-run can tell v1 changes from v2 edits. */
export type Provenance = {
  version: 1;
  units: Record<string, { v1Version: string; v1Sha: string; digest: string }>;
};

export const PROVENANCE_FILE = ".nori-migrate-v1.json";

/**
 * Skillsets managed centrally (from tilework-tech/nori-skillsets-library-public) rather than by any
 * one organization. An org never migrates them; machines read them from the central tier.
 */
export const CENTRAL_SKILLSETS: ReadonlySet<string> = new Set(["sessions-platform"]);

const isCentral = (name: string): boolean =>
  CENTRAL_SKILLSETS.has(name) || name.startsWith("public/");

/** Server-set or v1-only manifest fields that carry nothing a v2 manifest can hold. */
const SILENTLY_DROPPED = new Set([
  "registryURL",
  "type",
  "skills",
  "subagents",
  "slashcommands",
  "name",
  "version",
  "dependencies",
]);
const CARRIED = ["description", "license", "keywords"] as const;

/** v1-only metadata files at a skillset's root: v2 has no use for them. */
const V1_ONLY_ROOT_FILES = new Set(["skills.json", "profile.json"]);

const MANIFEST = "nori.json";

export const treeDigest = (files: UnitFiles): string => {
  const hash = createHash("sha256");
  for (const name of [...files.keys()].sort()) {
    const bytes = files.get(name) as Buffer;
    // The mode is part of the content: a script that lost its executable bit has changed.
    hash
      .update(name)
      .update(isExecutable(bytes) ? "\0x\0" : "\0-\0")
      .update(bytes)
      .update("\0");
  }
  return hash.digest("hex");
};

const sameTree = (a: UnitFiles, b: UnitFiles): boolean => treeDigest(a) === treeDigest(b);

const json = (value: unknown): Buffer => Buffer.from(`${JSON.stringify(value, null, 2)}\n`, "utf8");

const readJson = (bytes: Buffer | undefined): Record<string, unknown> | undefined => {
  if (bytes === undefined) return undefined;
  try {
    const value = JSON.parse(bytes.toString("utf8")) as unknown;
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
};

const sortedRecord = (record: Record<string, string>): Record<string, string> =>
  Object.fromEntries(Object.entries(record).sort(([a], [b]) => a.localeCompare(b)));

const exact = (version: string): boolean => semver.valid(version) === version;

/** Files under `prefix/`, re-rooted at it. */
const subtree = (files: Map<string, Buffer>, prefix: string): Map<string, Buffer> =>
  new Map(
    [...files]
      .filter(([name]) => name.startsWith(`${prefix}/`))
      .map(([name, bytes]) => [name.slice(prefix.length + 1), bytes]),
  );

const without = (files: Map<string, Buffer>, name: string): Map<string, Buffer> =>
  new Map([...files].filter(([candidate]) => candidate !== name));

const nameProblems = (name: string): Array<string> => {
  const problems = validateUnitName(name);
  return problems.length > 0
    ? [`v2 cannot use the name ${JSON.stringify(name)}: ${problems.join("; ")}`]
    : [];
};

/** v1 manifest fields carried into v2, plus a note naming the ones that were dropped. */
const carriedFields = (
  v1: Record<string, unknown>,
  warnings: Array<string>,
): Record<string, unknown> => {
  const carried: Record<string, unknown> = {};
  for (const key of CARRIED) {
    const value = v1[key];
    if (value === undefined || value === null || value === "") continue;
    if (key === "keywords" && !(Array.isArray(value) && value.every((k) => typeof k === "string")))
      continue;
    if (key !== "keywords" && typeof value !== "string") continue;
    carried[key] = value;
  }
  const dropped = Object.keys(v1).filter(
    (key) =>
      !SILENTLY_DROPPED.has(key) &&
      !(CARRIED as ReadonlyArray<string>).includes(key) &&
      key !== "scripts" &&
      v1[key] !== null &&
      v1[key] !== undefined,
  );
  if (dropped.length > 0)
    warnings.push(`v2 manifests have no field for ${dropped.join(", ")}; dropped from nori.json`);
  return carried;
};

const skippedEntries = (pkg: V1Package): Array<string> =>
  pkg.skipped.map(
    (entry) => `the v1 archive holds ${entry.path}, which is not migrated: ${entry.reason}`,
  );

const nestedManifests = (files: UnitFiles, allowed: (name: string) => boolean): Array<string> =>
  [...files.keys()]
    .filter((name) => (name === MANIFEST || name.endsWith(`/${MANIFEST}`)) && !allowed(name))
    .map(
      (name) =>
        `${name} would sit at a location v2 does not accept for a nori.json; rename or remove it in v1 first`,
    );

/** A shared unit's v1 latest, as the dependency index sees it. */
type SharedIndex = Map<string, { version: string; available: boolean; files?: UnitFiles }>;

const resolveFloors = (
  declared: unknown,
  kind: "skill" | "subagent",
  index: SharedIndex,
  reasons: Array<string>,
  warnings: Array<string>,
): Record<string, string> => {
  const floors: Record<string, string> = {};
  if (declared === undefined || declared === null) return floors;
  if (typeof declared !== "object" || Array.isArray(declared)) {
    reasons.push(`dependencies.${kind === "skill" ? "skills" : "subagents"} is not an object`);
    return floors;
  }
  for (const [name, rawSpec] of Object.entries(declared as Record<string, unknown>)) {
    const spec = typeof rawSpec === "string" ? rawSpec.trim() : "";
    const shared = index.get(name);
    if (shared === undefined) {
      reasons.push(`depends on ${kind} ${name}, which the org's v1 registry does not have`);
      continue;
    }
    if (!shared.available) {
      reasons.push(`depends on ${kind} ${name}, which cannot convert`);
      continue;
    }
    if (exact(spec)) {
      if (semver.gt(spec, shared.version)) {
        reasons.push(
          `depends on ${kind} ${name} ${spec}, newer than its v1 latest ${shared.version}`,
        );
        continue;
      }
      if (semver.lt(spec, shared.version))
        warnings.push(
          `pins ${kind} ${name} ${spec}; only the latest (${shared.version}) is migrated, so v2 ships ${shared.version}`,
        );
      floors[name] = spec;
    } else {
      warnings.push(
        `declares ${kind} ${name} as ${JSON.stringify(rawSpec)}, which is not an exact version; floored at its latest ${shared.version}`,
      );
      floors[name] = shared.version;
    }
  }
  return floors;
};

type Conversion = { ok: true; files: UnitFiles } | { ok: false };

/**
 * A package without the `.git` files and folders some v1 uploads swept up. Written into a checkout
 * they would turn the unit into an embedded repository, and Git would commit none of its files.
 */
const withoutGitMetadata = (pkg: V1Package): V1Package => {
  const removed = [...pkg.files.keys()].filter((name) => name.split("/").includes(".git"));
  if (removed.length === 0) return pkg;
  return {
    ...pkg,
    files: new Map([...pkg.files].filter(([name]) => !removed.includes(name))),
    gitMetadata: removed.sort(),
  };
};

const gitMetadataWarning = (pkg: V1Package, warnings: Array<string>): void => {
  const removed = pkg.gitMetadata ?? [];
  if (removed.length === 0) return;
  const shown = removed.slice(0, 3).join(", ");
  warnings.push(
    `dropped Git metadata swept into the v1 upload (${removed.length} file${removed.length === 1 ? "" : "s"}: ${shown}${removed.length > 3 ? ", ..." : ""})`,
  );
};

const convertShared = (
  pkg: V1Package,
  reasons: Array<string>,
  warnings: Array<string>,
  /** Null to leave dependencies out, before every shared unit's outcome is known. */
  index: { skills: SharedIndex; agents: SharedIndex } | null,
): Conversion => {
  if (pkg.unreadable !== undefined) {
    reasons.push(pkg.unreadable);
    return { ok: false };
  }
  gitMetadataWarning(pkg, warnings);
  const type = pkg.kind === "skill" ? "skill" : "subagent";
  const entryFile = type === "skill" ? "SKILL.md" : "SUBAGENT.md";
  reasons.push(...nameProblems(pkg.name));
  if (!exact(pkg.version))
    reasons.push(`v1 version ${JSON.stringify(pkg.version)} is not an exact semantic version`);
  reasons.push(...skippedEntries(pkg));

  let files = new Map(pkg.files);
  if (!files.has(entryFile) && type === "subagent") {
    const candidates = [...files.keys()].filter(
      (name) => !name.includes("/") && name.endsWith(".md") && name !== "README.md",
    );
    if (candidates.length === 1) {
      const only = candidates[0] as string;
      files.set(entryFile, files.get(only) as Buffer);
      files = without(files, only);
      warnings.push(`${only} renamed to ${entryFile}`);
    }
  }
  if (!files.has(entryFile)) reasons.push(`the v1 package has no ${entryFile}`);
  reasons.push(...nestedManifests(files, (name) => name === MANIFEST));

  const v1 = readJson(files.get(MANIFEST)) ?? {};
  if (files.has(MANIFEST) && readJson(files.get(MANIFEST)) === undefined)
    warnings.push("the v1 nori.json could not be read; rebuilt from registry metadata");
  if (typeof v1.version === "string" && v1.version !== pkg.version)
    warnings.push(`v1 nori.json says ${v1.version}; the registry's latest ${pkg.version} wins`);

  const v2: Record<string, unknown> = {
    name: pkg.name,
    version: pkg.version,
    type,
    ...carriedFields(v1, warnings),
  };
  if (type === "skill" && Array.isArray(v1.scripts) && v1.scripts.length > 0) {
    if (v1.scripts.every((script) => typeof script === "string")) v2.scripts = v1.scripts;
  }
  if (index !== null) {
    const deps = (v1.dependencies ?? {}) as Record<string, unknown>;
    const skills = resolveFloors(deps.skills, "skill", index.skills, reasons, warnings);
    const agents = resolveFloors(deps.subagents, "subagent", index.agents, reasons, warnings);
    if (Object.keys(skills).length + Object.keys(agents).length > 0) {
      v2.dependencies = {
        ...(Object.keys(skills).length > 0 ? { skills: sortedRecord(skills) } : {}),
        ...(Object.keys(agents).length > 0 ? { agents: sortedRecord(agents) } : {}),
      };
    }
  }
  const parsed = parseManifest(v2);
  if (!parsed.ok) reasons.push(`the converted nori.json is not valid in v2: ${parsed.message}`);
  if (reasons.length > 0) return { ok: false };
  files.set(MANIFEST, json(v2));
  return { ok: true, files };
};

const unknownMarkers = (text: string): Array<string> => {
  const known = new Set<string>(TEMPLATE_VARIABLES);
  const markers = new Set<string>();
  for (const match of text.matchAll(/\{\{([A-Za-z_][A-Za-z0-9_.-]*)\}\}/g)) {
    const name = match[1] as string;
    if (!known.has(name) && name !== "else") markers.add(`{{${name}}}`);
  }
  return [...markers];
};

/**
 * A skillset's skills or subagents: each becomes a member, or a declared dependency when it is a
 * materialized copy of a shared unit (it still carries the unit's registry manifest) or is byte for
 * byte the shared unit's latest content.
 */
const convertMembers = (
  pkg: V1Package,
  v1Dir: "skills" | "subagents",
  index: SharedIndex,
  floors: Record<string, string>,
  out: UnitFiles,
  reasons: Array<string>,
  warnings: Array<string>,
): void => {
  const kind = v1Dir === "skills" ? "skill" : "subagent";
  const entryFile = v1Dir === "skills" ? "SKILL.md" : "SUBAGENT.md";
  const v2Dir = v1Dir === "skills" ? "skills" : "agents";
  const all = subtree(pkg.files, v1Dir);
  const members = new Map<string, UnitFiles>();
  for (const [name, bytes] of all) {
    const slash = name.indexOf("/");
    if (slash < 0) {
      if (v1Dir === "subagents" && name.endsWith(".md")) {
        members.set(name.slice(0, -3), new Map([[entryFile, bytes]]));
      } else {
        warnings.push(`${v1Dir}/${name} is not inside a unit folder; dropped`);
      }
      continue;
    }
    const unit = name.slice(0, slash);
    const files = members.get(unit) ?? new Map<string, Buffer>();
    files.set(name.slice(slash + 1), bytes);
    members.set(unit, files);
  }

  for (const [name, files] of [...members].sort(([a], [b]) => a.localeCompare(b))) {
    const label = `${v1Dir}/${name}`;
    const manifest = readJson(files.get(MANIFEST));
    const content = without(files, MANIFEST);
    const shared = index.get(name);
    const sharedContent = shared?.files === undefined ? undefined : without(shared.files, MANIFEST);
    const materialized =
      manifest?.type === kind && typeof manifest.version === "string" && exact(manifest.version);

    if (materialized) {
      const version = manifest.version as string;
      if (shared === undefined || !shared.available) {
        reasons.push(
          `${label} is a copy of ${kind} ${name}@${version}, which ${shared === undefined ? "the org's v1 registry does not have" : "cannot convert"}`,
        );
        continue;
      }
      if (semver.gt(version, shared.version)) {
        reasons.push(
          `${label} is a copy of ${kind} ${name}@${version}, newer than its v1 latest ${shared.version}`,
        );
        continue;
      }
      floors[name] = floors[name] ?? version;
      warnings.push(
        `${label} was a materialized copy of ${kind} ${name}@${version}; now a declared dependency`,
      );
      continue;
    }
    if (shared?.available && sharedContent !== undefined && sameTree(content, sharedContent)) {
      floors[name] = floors[name] ?? shared.version;
      warnings.push(
        `${label} was an inline copy identical to shared ${kind} ${name}@${shared.version}; now a declared dependency`,
      );
      continue;
    }
    reasons.push(...nameProblems(name).map((problem) => `${label}: ${problem}`));
    if (!content.has(entryFile)) {
      reasons.push(`${label} has no ${entryFile}`);
      continue;
    }
    reasons.push(...nestedManifests(content, () => false).map((problem) => `${label}/${problem}`));
    if (shared !== undefined)
      warnings.push(
        `${label} shadows shared ${kind} ${name} with different content; the skillset's own copy wins in v2`,
      );
    if (name in floors)
      warnings.push(`${label} is also a declared dependency; the member shadows it in v2 releases`);
    for (const [relative, bytes] of content) out.set(`${v2Dir}/${name}/${relative}`, bytes);
  }
};

const convertSkillset = (
  pkg: V1Package,
  reasons: Array<string>,
  warnings: Array<string>,
  index: { skills: SharedIndex; agents: SharedIndex },
): Conversion => {
  if (pkg.unreadable !== undefined) {
    reasons.push(pkg.unreadable);
    return { ok: false };
  }
  gitMetadataWarning(pkg, warnings);
  reasons.push(...nameProblems(pkg.name));
  if (!exact(pkg.version))
    reasons.push(`v1 version ${JSON.stringify(pkg.version)} is not an exact semantic version`);
  reasons.push(...skippedEntries(pkg));
  const v1 = readJson(pkg.files.get(MANIFEST));
  if (v1 === undefined) {
    reasons.push("the v1 package has no readable nori.json");
    return { ok: false };
  }

  const out: UnitFiles = new Map();
  const dropped: Array<string> = [];
  for (const [name, bytes] of pkg.files) {
    const top = name.split("/")[0] as string;
    if (name === MANIFEST || name === "AGENTS.md" || name === "CLAUDE.md") continue;
    if (top === "skills" || top === "subagents") continue;
    if (top === "mcp") {
      reasons.push(`${name}: v2 has no MCP server configuration, so mcp/ cannot be carried over`);
      continue;
    }
    if (top === "slashcommands") {
      out.set(`commands/${name.slice("slashcommands/".length)}`, bytes);
      continue;
    }
    if (V1_ONLY_ROOT_FILES.has(name)) {
      dropped.push(name);
      continue;
    }
    out.set(name, bytes);
  }
  if (dropped.length > 0)
    warnings.push(
      `v1-only metadata ${dropped.sort().join(", ")} dropped (dependencies come from nori.json)`,
    );
  reasons.push(...nestedManifests(out, () => false));

  const agentsMd = pkg.files.get("AGENTS.md");
  const claudeMd = pkg.files.get("CLAUDE.md");
  const instructions = agentsMd ?? claudeMd;
  if (agentsMd !== undefined && claudeMd !== undefined)
    warnings.push("CLAUDE.md dropped: AGENTS.md takes precedence in both v1 and v2");
  else if (claudeMd !== undefined) warnings.push("CLAUDE.md renamed to AGENTS.md");
  if (instructions === undefined)
    warnings.push(
      "the v1 skillset has no instructions; v2 requires an AGENTS.md, so an empty one is written",
    );
  out.set("AGENTS.md", instructions ?? Buffer.alloc(0));
  const markers = unknownMarkers((instructions ?? Buffer.alloc(0)).toString("utf8"));
  if (markers.length > 0)
    warnings.push(`AGENTS.md uses ${markers.join(", ")}, which v2 leaves as literal text`);

  const deps = (v1.dependencies ?? {}) as Record<string, unknown>;
  const skills = resolveFloors(deps.skills, "skill", index.skills, reasons, warnings);
  const agents = resolveFloors(deps.subagents, "subagent", index.agents, reasons, warnings);
  convertMembers(pkg, "skills", index.skills, skills, out, reasons, warnings);
  convertMembers(pkg, "subagents", index.agents, agents, out, reasons, warnings);

  const v2: Record<string, unknown> = {
    name: pkg.name,
    version: pkg.version,
    type: "skillset",
    ...carriedFields(v1, warnings),
  };
  if (Object.keys(skills).length + Object.keys(agents).length > 0) {
    v2.dependencies = {
      ...(Object.keys(skills).length > 0 ? { skills: sortedRecord(skills) } : {}),
      ...(Object.keys(agents).length > 0 ? { agents: sortedRecord(agents) } : {}),
    };
  }
  const parsed = parseManifest(v2);
  if (!parsed.ok) reasons.push(`the converted nori.json is not valid in v2: ${parsed.message}`);
  if (reasons.length > 0) return { ok: false };
  out.set(MANIFEST, json(v2));
  return { ok: true, files: out };
};

const declaresDependencies = (pkg: V1Package): boolean => {
  const deps = readJson(pkg.files.get(MANIFEST))?.dependencies;
  if (typeof deps !== "object" || deps === null) return false;
  return Object.values(deps as Record<string, unknown>).some(
    (value) => typeof value === "object" && value !== null && Object.keys(value).length > 0,
  );
};

const unitPath = (pkg: V1Package): string =>
  `${pkg.kind === "skillset" ? "skillsets" : pkg.kind === "skill" ? "skills" : "agents"}/${pkg.name}`;

const byName = (a: V1Package, b: V1Package): number => a.name.localeCompare(b.name);

/**
 * The per-unit plan for one run: shared skills, then shared agents, then skillsets, each sorted by
 * name, so the plan reads in the order a release must follow.
 */
export const planMigration = (input: {
  snapshot: V1Snapshot;
  /** Unit path to the folder's current files in the v2 checkout; absent when there is none. */
  existing: ReadonlyMap<string, UnitFiles>;
  provenance: Provenance;
  /** Release tags (`<unit>@<version>`) the v2 checkout knows. */
  tags: ReadonlySet<string>;
  /** Replace units edited in v2 since the last migration, or created there by hand. */
  overwrite: boolean;
}): Array<PlanEntry> => {
  const { existing, provenance, tags, overwrite } = input;
  const snapshot: V1Snapshot = {
    skillsets: input.snapshot.skillsets.map(withoutGitMetadata),
    skills: input.snapshot.skills.map(withoutGitMetadata),
    subagents: input.snapshot.subagents.map(withoutGitMetadata),
  };
  const index = { skills: new Map(), agents: new Map() } as {
    skills: SharedIndex;
    agents: SharedIndex;
  };
  const entries: Array<PlanEntry> = [];

  const decide = (
    pkg: V1Package,
    conversion: Conversion,
    reasons: Array<string>,
    warnings: Array<string>,
  ): PlanEntry => {
    const unit = unitPath(pkg);
    const base = {
      unit,
      v1: { kind: pkg.kind, name: pkg.name, version: pkg.version },
      v1Sha: pkg.sha,
      reasons,
      warnings,
    };
    if (!conversion.ok) return { ...base, status: "cannot-convert" };
    const files = conversion.files;
    const current = existing.get(unit);
    const record = provenance.units[unit];
    const refuseReleased = (): PlanEntry | null =>
      tags.has(`${unit}@${pkg.version}`)
        ? {
            ...base,
            status: "cannot-convert",
            reasons: [
              ...reasons,
              `${unit}@${pkg.version} is already released in v2 with other content; bump the version in v1 or edit in v2`,
            ],
          }
        : null;

    if (current === undefined) return refuseReleased() ?? { ...base, status: "create", files };
    if (sameTree(current, files)) return { ...base, status: "unchanged", files };
    if (record !== undefined && record.v1Sha === pkg.sha && record.v1Version === pkg.version) {
      return {
        ...base,
        status: "unchanged",
        files,
        warnings: [
          ...warnings,
          "edited in v2 since the last migration; v1 has not changed, so the v2 edit is kept",
        ],
      };
    }
    if (record !== undefined && treeDigest(current) === record.digest)
      return refuseReleased() ?? { ...base, status: "update", files };
    if (overwrite)
      return (
        refuseReleased() ?? {
          ...base,
          status: "update",
          files,
          warnings: [...warnings, "replaces content edited in v2 (--overwrite)"],
        }
      );
    return {
      ...base,
      status: "cannot-convert",
      reasons: [
        ...reasons,
        record === undefined
          ? `${unit} already exists in the v2 repo with different content that migrate-v1 did not write; pass --overwrite to replace it`
          : `${unit} was edited in v2 since the last migration and v1 changed too; reconcile by hand or pass --overwrite`,
      ],
    };
  };

  // Shared units first, so skillset dependencies are checked against their outcome. A shared
  // unit's own dependencies (rare in v1) are resolved once every shared unit's outcome is known,
  // and again whenever that makes a unit others may depend on unavailable.
  const sharedIndexFor = (pkg: V1Package): SharedIndex =>
    pkg.kind === "skill" ? index.skills : index.agents;
  const shared = [...[...snapshot.skills].sort(byName), ...[...snapshot.subagents].sort(byName)];
  for (const pkg of shared)
    sharedIndexFor(pkg).set(pkg.name, { version: pkg.version, available: false });
  const sharedEntries = shared.map((pkg) => {
    const reasons: Array<string> = [];
    const warnings: Array<string> = [];
    const conversion = convertShared(pkg, reasons, warnings, null);
    const entry = decide(pkg, conversion, reasons, warnings);
    const known = sharedIndexFor(pkg).get(pkg.name);
    if (known !== undefined) {
      // A unit that will exist in v2 (written now, or already there) can be depended on.
      known.available = entry.files !== undefined || existing.has(entry.unit);
      known.files = conversion.ok ? conversion.files : undefined;
    }
    return entry;
  });
  let settled = false;
  while (!settled) {
    settled = true;
    shared.forEach((pkg, position) => {
      if (sharedEntries[position]?.files === undefined || !declaresDependencies(pkg)) return;
      const reasons: Array<string> = [];
      const warnings: Array<string> = [];
      const entry = decide(pkg, convertShared(pkg, reasons, warnings, index), reasons, warnings);
      sharedEntries[position] = entry;
      if (entry.files !== undefined || existing.has(entry.unit)) return;
      sharedIndexFor(pkg).set(pkg.name, { version: pkg.version, available: false });
      settled = false;
    });
  }
  entries.push(...sharedEntries);

  for (const pkg of [...snapshot.skillsets].sort(byName)) {
    const reasons: Array<string> = [];
    const warnings: Array<string> = [];
    if (isCentral(pkg.name)) {
      entries.push({
        unit: unitPath(pkg),
        v1: { kind: pkg.kind, name: pkg.name, version: pkg.version },
        v1Sha: pkg.sha,
        status: "skipped",
        reasons: [
          "central tier: managed centrally from nori-skillsets-library-public, not migrated per org",
        ],
        warnings,
      });
      continue;
    }
    entries.push(decide(pkg, convertSkillset(pkg, reasons, warnings, index), reasons, warnings));
  }
  return entries;
};
