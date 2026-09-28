import { spawn } from "node:child_process";

import semver from "semver";

import { readBlobs, validSegment } from "./gitSource.js";
import { parseManifest, type Manifest } from "./manifest.js";

/**
 * The release build: closure resolution and the release tree, commit and tag, written against
 * local Git. The registrar carries its own copy of this code (`features/publish/publish.ts`,
 * `features/publish/release.ts` and `features/resolve/resolve.ts`); both follow the same
 * specification, so the same inputs give the same tree. The conformance tests in
 * `src/commands/release.test.ts` hold them to that.
 */

/** Runs one Git command in a repository and answers its stdout. */
export type GitRunner = (
  args: Array<string>,
  input?: string,
  env?: NodeJS.ProcessEnv,
) => Promise<string>;

/** A Git runner for `root`, which can feed a command its standard input. */
export const gitRunner =
  (root: string, env: NodeJS.ProcessEnv, config: Array<string> = []): GitRunner =>
  (args, input, extra) =>
    new Promise((resolve, reject) => {
      const child = spawn("git", [...config.flatMap((item) => ["-c", item]), "-C", root, ...args], {
        env: { ...env, ...extra },
        stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
      });
      const out: Array<Buffer> = [];
      const errors: Array<Buffer> = [];
      child.stdout?.on("data", (chunk: Buffer) => out.push(chunk));
      child.stderr?.on("data", (chunk: Buffer) => errors.push(chunk));
      child.on("error", reject);
      // A command that exits before reading its input is reported by its exit status instead.
      child.stdin?.on("error", () => undefined);
      child.on("close", (code) => {
        if (code === 0) {
          resolve(Buffer.concat(out).toString("utf8"));
          return;
        }
        const stderr = Buffer.concat(errors).toString("utf8").trim();
        reject(
          Object.assign(new Error(stderr || `git ${args[0] ?? ""} exited with ${code}`), {
            exitCode: code,
          }),
        );
      });
      child.stdin?.end(input);
    });

export const MANIFEST_FILE = "nori.json";
const SKILLS_DIR = "skills";
const AGENTS_DIR = "agents";

type UnitType = "skillset" | "skill" | "subagent";

/**
 * A unit's identity, derived from where it sits in the repository. `parent` is set only for a
 * skill or agent that belongs to a skillset, which is released with its skillset.
 */
export type UnitPath = { path: string; type: UnitType; name: string; parent: string | null };

const TOP_LEVEL_TYPES: Record<string, UnitType | undefined> = {
  skillsets: "skillset",
  [SKILLS_DIR]: "skill",
  [AGENTS_DIR]: "subagent",
};
const MEMBER_TYPES: Record<string, UnitType | undefined> = {
  [SKILLS_DIR]: "skill",
  [AGENTS_DIR]: "subagent",
};

export const parseUnitPath = (path: string): UnitPath | null => {
  const segments = path.split("/");
  if (!segments.every(validSegment)) return null;
  if (segments.length === 2) {
    const [root = "", name = ""] = segments;
    const type = TOP_LEVEL_TYPES[root];
    return type === undefined ? null : { path, type, name, parent: null };
  }
  if (segments.length === 4) {
    const [root = "", skillset = "", memberDir = "", name = ""] = segments;
    const type = MEMBER_TYPES[memberDir];
    if (root !== "skillsets" || type === undefined) return null;
    return { path, type, name, parent: `${root}/${skillset}` };
  }
  return null;
};

const isExactVersion = (value: string): boolean => semver.valid(value) === value;

/**
 * The release tag `<unit-path>@<version>`, or null for anything that cannot be released: a path
 * outside the layout, a skillset member, a version that is not exact, or a name Git would reject.
 */
export const formatTag = (unitPath: string, version: string): string | null => {
  const unit = parseUnitPath(unitPath);
  if (unit === null || unit.parent !== null || !isExactVersion(version)) return null;
  // The version joins the unit's name in the tag's last ref component, so the join is checked.
  if (!validSegment(`${unit.name}@${version}`)) return null;
  return `${unitPath}@${version}`;
};

/** Decodes a release tag, splitting at the last `@`. */
const parseTag = (tag: string): { unitPath: string; version: string } | null => {
  const separator = tag.lastIndexOf("@");
  if (separator <= 0) return null;
  const version = tag.slice(separator + 1);
  return isExactVersion(version) ? { unitPath: tag.slice(0, separator), version } : null;
};

type Diagnostic = { code: string; severity: "error" | "warning"; message: string };

/** A manifest read from Git, with the messages that explain why it could not be. */
const readManifest = (source: string): { value: Manifest | null; messages: Array<string> } => {
  let raw: unknown;
  try {
    raw = JSON.parse(source);
  } catch (error) {
    return { value: null, messages: [error instanceof Error ? error.message : String(error)] };
  }
  const parsed = parseManifest(raw);
  if (!parsed.ok) return { value: null, messages: [parsed.message] };
  if (parsed.value.type !== "skill" && (parsed.value.scripts?.length ?? 0) > 0)
    return {
      value: null,
      messages: [`scripts are only allowed on a skill, not on a ${parsed.value.type}`],
    };
  return { value: parsed.value, messages: [] };
};

type TreeEntry = { name: string; mode: string; type: "blob" | "tree" | "commit"; sha: string };
type CommitObject = { tree: string; parents: Array<string> };
type Identity = { name: string; email: string };

const TREE_TYPES = new Set(["blob", "tree", "commit"]);

/** The object reads and writes a release is built from, answered by Git plumbing. */
const gitObjects = (raw: GitRunner) => {
  const git: GitRunner = async (args, input, env) => (await raw(args, input, env)).trimEnd();
  const resolve = async (ref: string): Promise<string | null> => {
    if (ref.startsWith("-") || /[\s\0]/.test(ref)) return null;
    return git(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]).catch(() => null);
  };
  return {
    resolve,
    file: async (path: string, ref: string): Promise<string | null> => {
      const commit = await resolve(ref);
      if (commit === null) return null;
      return raw(["cat-file", "blob", `${commit}:${path}`]).catch(() => null);
    },
    /** The ref names under `namespace`, without it. */
    tagNames: async (namespace: string): Promise<Array<string>> =>
      (await git(["for-each-ref", "--format=%(refname)", namespace]))
        .split("\n")
        .filter((ref) => ref.startsWith(namespace))
        .map((ref) => ref.slice(namespace.length)),
    subtree: async (commit: string, path: string): Promise<string | null> => {
      const sha = await git(["rev-parse", "--verify", "--quiet", `${commit}:${path}`]).catch(
        () => null,
      );
      if (sha === null) return null;
      return (await git(["cat-file", "-t", sha])) === "tree" ? sha : null;
    },
    treeEntries: async (tree: string): Promise<Array<TreeEntry>> =>
      (await git(["ls-tree", "-z", tree]))
        .split("\0")
        .filter(Boolean)
        .map((line) => {
          const tab = line.indexOf("\t");
          const [mode = "", type = "", sha = ""] = line.slice(0, tab).split(" ");
          if (!TREE_TYPES.has(type)) throw new Error(`Unknown tree entry ${line}`);
          return { name: line.slice(tab + 1), mode, type: type as TreeEntry["type"], sha };
        }),
    createTree: (entries: ReadonlyArray<TreeEntry>): Promise<string> =>
      git(
        ["mktree", "-z"],
        entries
          .map((entry) => `${entry.mode} ${entry.type} ${entry.sha}\t${entry.name}\0`)
          .join(""),
      ),
    createCommit: (input: {
      tree: string;
      parents: Array<string>;
      message: string;
      author: Identity;
    }): Promise<string> =>
      git(
        ["commit-tree", input.tree, ...input.parents.flatMap((parent) => ["-p", parent])],
        input.message,
        {
          GIT_AUTHOR_NAME: input.author.name,
          GIT_AUTHOR_EMAIL: input.author.email,
          GIT_COMMITTER_NAME: input.author.name,
          GIT_COMMITTER_EMAIL: input.author.email,
        },
      ),
    commitObject: async (sha: string): Promise<CommitObject | null> => {
      const commit = await resolve(sha);
      if (commit === null) return null;
      const [tree = "", ...parents] = (
        (await git(["rev-list", "--no-walk", "--format=%T %P", commit])).split("\n")[1] ?? ""
      )
        .split(" ")
        .filter(Boolean);
      return { tree, parents };
    },
    /** Creates the annotated tag only where no ref of that name exists yet. */
    createTag: async (input: {
      name: string;
      commit: string;
      message: string;
      tagger: Identity;
    }): Promise<"created" | "exists"> => {
      await git(["check-ref-format", `refs/tags/${input.name}`]);
      const oneLine = (value: string): string => value.replace(/[<>\n]/g, "");
      const tag = await git(
        ["mktag"],
        `object ${input.commit}\ntype commit\ntag ${input.name}\n` +
          `tagger ${oneLine(input.tagger.name)} <${oneLine(input.tagger.email)}> ` +
          `${Math.floor(Date.now() / 1000)} +0000\n\n${input.message}\n`,
      );
      // An empty old value makes the update create-only, in either object format.
      const created = await git(["update-ref", `refs/tags/${input.name}`, tag, ""]).then(
        () => true,
        async (error: unknown) => {
          // Only a ref that is already there is a lost race; any other failure is the repository's.
          if ((await resolve(`refs/tags/${input.name}`)) === null) throw error;
          return false;
        },
      );
      return created ? "created" : "exists";
    },
  };
};

type Objects = ReturnType<typeof gitObjects>;

/** Every release of a unit, and the manifest a release carries. */
type Catalog = {
  versions: (unitPath: string) => Promise<Array<{ version: string; sha: string }>>;
  manifest: (unitPath: string, version: string) => Promise<string | null>;
};

/** The catalog of releases, read from the release tags under `namespace`. */
const tagCatalog = (objects: Objects, namespace: string): Catalog => ({
  versions: async (unitPath) => {
    const found = await Promise.all(
      (await objects.tagNames(namespace)).map(async (name) => {
        const tag = parseTag(name);
        if (tag === null || tag.unitPath !== unitPath) return null;
        const sha = await objects.resolve(`${namespace}${name}`);
        return sha === null ? null : { version: tag.version, sha };
      }),
    );
    return found.filter((release) => release !== null);
  },
  manifest: async (unitPath, version) => {
    const tag = formatTag(unitPath, version);
    return tag === null ? null : objects.file(`${unitPath}/${MANIFEST_FILE}`, `${namespace}${tag}`);
  },
});

/** One declared dependency, kept so floors can be checked against the pick. */
type Edge = { from: string; to: string; floor: string };

const edgesOf = (from: string, manifest: Manifest): Array<Edge> =>
  ([SKILLS_DIR, AGENTS_DIR] as const).flatMap((dir) =>
    Object.entries(manifest.dependencies?.[dir] ?? {}).map(([name, floor]) => ({
      from,
      to: `${dir}/${name}`,
      floor,
    })),
  );

/** The latest release: the highest stable version, else the highest prerelease. */
const highestPublished = (
  versions: ReadonlyArray<{ version: string; sha: string }>,
): { version: string; sha: string } | null => {
  const exact = versions.filter((release) => isExactVersion(release.version));
  const stable = exact.filter((release) => semver.prerelease(release.version) === null);
  const ordered = [...(stable.length > 0 ? stable : exact)].sort((a, b) =>
    semver.rcompare(a.version, b.version),
  );
  return ordered[0] ?? null;
};

type Graph = ReadonlyMap<string, Set<string>>;

const reachable = (start: string, step: Graph, within: ReadonlySet<string>): Set<string> => {
  const seen = new Set<string>([start]);
  const queue = [start];
  for (let unit = queue.shift(); unit !== undefined; unit = queue.shift()) {
    for (const neighbour of step.get(unit) ?? []) {
      if (within.has(neighbour) && !seen.has(neighbour)) {
        seen.add(neighbour);
        queue.push(neighbour);
      }
    }
  }
  return seen;
};

/**
 * Orders unreleased units dependencies first (Kahn's algorithm, taking ready units in sorted
 * order). A cycle releases one strongly connected component and carries on, so only genuine cycle
 * members are reported as unorderable.
 */
const publishOrder = (
  units: ReadonlySet<string>,
  edges: ReadonlyArray<Edge>,
): { order: Array<string>; cyclic: Array<string> } => {
  const blockedBy = new Map<string, Set<string>>();
  const blocking = new Map<string, Set<string>>();
  for (const unit of units) {
    blockedBy.set(unit, new Set());
    blocking.set(unit, new Set());
  }
  for (const edge of edges) {
    if (!units.has(edge.from) || !units.has(edge.to) || edge.from === edge.to) continue;
    blockedBy.get(edge.from)?.add(edge.to);
    blocking.get(edge.to)?.add(edge.from);
  }

  const pending = new Set(units);
  const order: Array<string> = [];
  const cyclic: Array<string> = [];
  const release = (unit: string): void => {
    pending.delete(unit);
    order.push(unit);
    for (const blocked of blocking.get(unit) ?? []) blockedBy.get(blocked)?.delete(unit);
  };

  while (pending.size > 0) {
    const next = [...pending].filter((unit) => blockedBy.get(unit)?.size === 0).sort()[0];
    if (next !== undefined) {
      release(next);
      continue;
    }
    const component = [...pending]
      .sort()
      .map((unit) => {
        const upstream = reachable(unit, blocking, pending);
        return [...reachable(unit, blockedBy, pending)]
          .filter((other) => upstream.has(other))
          .sort();
      })
      .find((members) => members.length > 1);
    if (component === undefined) break;
    cyclic.push(...component);
    for (const member of component) release(member);
  }
  return { order, cyclic: cyclic.sort() };
};

type Resolution = {
  /** Each closure unit's release commit, or null when anything went wrong. */
  resolved: Record<string, { version: string; sha: string }> | null;
  /** Units the closure needs that have no release, dependencies first. */
  unpublished: Array<string>;
  diagnostics: Array<Diagnostic>;
};

/**
 * Resolves a unit's dependency closure. Every dependency, direct and transitive, resolves to its
 * latest release, whose manifest is read at its tag; floors are checked against the pick
 * afterwards. `mainManifests` lets the walk continue past a unit that has never been released.
 */
const resolveClosure = async (input: {
  unitPath: string;
  manifest: Manifest;
  catalog: Catalog;
  mainManifests: ReadonlyMap<string, Manifest>;
}): Promise<Resolution> => {
  const { unitPath: root, catalog, mainManifests } = input;
  const diagnostics: Array<Diagnostic> = [];
  const declared: Array<Edge> = [];
  const selected = new Map<string, { version: string; sha: string }>();
  const unpublished = new Set<string>();
  const visited = new Set<string>([root]);
  const error = (code: string, message: string): Diagnostic => ({
    code,
    severity: "error",
    message,
  });

  // Findings are returned rather than pushed, so their order does not depend on timing.
  const expand = async (
    unitPath: string,
  ): Promise<{ edges: Array<Edge>; found: Array<Diagnostic> }> => {
    const pick = highestPublished(await catalog.versions(unitPath));
    if (pick === null) {
      unpublished.add(unitPath);
      const onMain = mainManifests.get(unitPath);
      return { edges: onMain === undefined ? [] : edgesOf(unitPath, onMain), found: [] };
    }
    selected.set(unitPath, pick);
    const source = await catalog.manifest(unitPath, pick.version);
    if (source === null)
      return {
        edges: [],
        found: [
          error("missing_manifest", `${unitPath}@${pick.version} carries no ${MANIFEST_FILE}`),
        ],
      };
    const parsed = readManifest(source);
    if (parsed.value === null)
      return {
        edges: [],
        found: parsed.messages.map((message) =>
          error("manifest_invalid", `${unitPath}/${MANIFEST_FILE}: ${message}`),
        ),
      };
    return { edges: edgesOf(unitPath, parsed.value), found: [] };
  };

  let frontier = edgesOf(root, input.manifest);
  while (frontier.length > 0) {
    const wanted: Array<Edge> = [];
    for (const edge of frontier) {
      // There is one folder per unit, so a unit cannot appear in its own closure.
      if (edge.to === root) {
        diagnostics.push({
          code: "self_dependency",
          severity: "warning",
          message: `${root} is in its own dependency closure and is left out of it`,
        });
        continue;
      }
      if (parseUnitPath(edge.to) === null) {
        diagnostics.push(
          error(
            "invalid_dependency_name",
            `${edge.from}/${MANIFEST_FILE}: "${edge.to.slice(edge.to.indexOf("/") + 1)}" cannot name a unit`,
          ),
        );
        continue;
      }
      wanted.push(edge);
    }
    declared.push(...wanted);
    const fresh = [...new Set(wanted.map((edge) => edge.to))].filter(
      (unitPath) => !visited.has(unitPath),
    );
    for (const unitPath of fresh) visited.add(unitPath);
    const expanded = await Promise.all(fresh.map(expand));
    diagnostics.push(...expanded.flatMap((result) => result.found));
    frontier = expanded.flatMap((result) => result.edges);
  }

  for (const edge of declared) {
    if (unpublished.has(edge.to)) {
      diagnostics.push(
        error("unpublished_dependency", `No version of ${edge.to} has been published`),
      );
      continue;
    }
    const pick = selected.get(edge.to);
    if (pick === undefined || semver.gte(pick.version, edge.floor)) continue;
    diagnostics.push(
      error(
        "floor_unsatisfied",
        `${edge.to} is published no higher than ${pick.version}, below the ${edge.floor} this requires`,
      ),
    );
  }

  const { order, cyclic } = publishOrder(unpublished, declared);
  if (cyclic.length > 0)
    diagnostics.push({
      code: "dependency_cycle",
      severity: "warning",
      message: `No publish order satisfies these mutually dependent units: ${cyclic.join(", ")}`,
    });

  const resolved: Record<string, { version: string; sha: string }> = {};
  for (const unitPath of [...selected.keys()].sort()) {
    const pick = selected.get(unitPath);
    if (pick !== undefined) resolved[unitPath] = { version: pick.version, sha: pick.sha };
  }
  return {
    resolved: diagnostics.some((finding) => finding.severity === "error") ? null : resolved,
    unpublished: order,
    diagnostics,
  };
};

/** A folder of a release tree not written yet: reused objects, or further planned folders. */
type PlannedFolder = { entries: Map<string, TreeEntry | PlannedFolder> };
type ReleasePlan = { root: PlannedFolder; warnings: Array<string> };

const planned = (entries: Iterable<[string, TreeEntry | PlannedFolder]>): PlannedFolder => ({
  entries: new Map(entries),
});
const isPlanned = (entry: TreeEntry | PlannedFolder): entry is PlannedFolder => "entries" in entry;
const folder = (name: string, sha: string): TreeEntry => ({
  name,
  mode: "040000",
  type: "tree",
  sha,
});
const folderAt = async (objects: Objects, commit: string, path: string): Promise<string> => {
  const tree = await objects.subtree(commit, path);
  if (tree === null) throw new Error(`${path} is not a folder at ${commit}`);
  return tree;
};

/**
 * Plans the tree of one release commit: only the unit's folder at `commit`. A skillset's folder
 * also receives a copy of every unit in `dependencies`, read from that unit's own release. A copy
 * that shares its name with one of the skillset's own skills or agents is left out with a warning;
 * the skillset's own unit wins. The plan depends only on the content read.
 */
const planRelease = async (
  objects: Objects,
  input: {
    unit: UnitPath;
    commit: string;
    dependencies: ReadonlyArray<{ unitPath: string; commit: string }>;
  },
): Promise<ReleasePlan> => {
  const { unit, commit } = input;
  const own = await folderAt(objects, commit, unit.path);
  const [top = ""] = unit.path.split("/");
  if (unit.type !== "skillset")
    return { root: planned([[top, planned([[unit.name, folder(unit.name, own)]])]]), warnings: [] };

  const entries = new Map<string, TreeEntry | PlannedFolder>(
    (await objects.treeEntries(own)).map((entry) => [entry.name, entry]),
  );
  const members = new Map<string, Map<string, TreeEntry>>();
  for (const dir of [SKILLS_DIR, AGENTS_DIR]) {
    const existing = entries.get(dir);
    members.set(
      dir,
      new Map(
        existing !== undefined && !isPlanned(existing) && existing.type === "tree"
          ? (await objects.treeEntries(existing.sha)).map((entry) => [entry.name, entry])
          : [],
      ),
    );
  }

  const warnings: Array<string> = [];
  const dependencies = [...input.dependencies].sort((a, b) =>
    a.unitPath < b.unitPath ? -1 : a.unitPath > b.unitPath ? 1 : 0,
  );
  let copied = false;
  for (const dependency of dependencies) {
    const shared = parseUnitPath(dependency.unitPath);
    if (shared === null || shared.type === "skillset" || shared.parent !== null)
      throw new Error(`${dependency.unitPath} cannot be copied into a release`);
    const [dir = ""] = shared.path.split("/");
    const into = members.get(dir);
    if (into === undefined) throw new Error(`${dependency.unitPath} has no place in a skillset`);
    if (into.has(shared.name)) {
      warnings.push(
        `${unit.path}/${dir}/${shared.name} is released in place of ${shared.path}, which has the same name.`,
      );
      continue;
    }
    into.set(
      shared.name,
      folder(shared.name, await folderAt(objects, dependency.commit, shared.path)),
    );
    copied = true;
  }
  if (copied)
    for (const [dir, units] of members) if (units.size > 0) entries.set(dir, planned(units));

  return { root: planned([[top, planned([[unit.name, planned(entries)]])]]), warnings };
};

/** Writes every planned folder, deepest first, and answers the root tree. */
const writeRelease = (objects: Objects, plan: ReleasePlan): Promise<string> => {
  const write = async (node: PlannedFolder): Promise<string> =>
    objects.createTree(
      await Promise.all(
        [...node.entries].map(async ([name, entry]) =>
          isPlanned(entry) ? folder(name, await write(entry)) : entry,
        ),
      ),
    );
  return write(plan.root);
};

/** Whether an existing tree is exactly the planned one, read without writing anything. */
const matchesRelease = (objects: Objects, plan: ReleasePlan, tree: string): Promise<boolean> => {
  const matches = async (node: PlannedFolder, sha: string): Promise<boolean> => {
    const existing = await objects.treeEntries(sha);
    if (existing.length !== node.entries.size) return false;
    for (const entry of existing) {
      const wanted = node.entries.get(entry.name);
      if (wanted === undefined) return false;
      if (isPlanned(wanted)) {
        if (entry.type !== "tree" || !(await matches(wanted, entry.sha))) return false;
      } else if (
        wanted.sha !== entry.sha ||
        wanted.type !== entry.type ||
        Number.parseInt(wanted.mode, 8) !== Number.parseInt(entry.mode, 8)
      ) {
        return false;
      }
    }
    return true;
  };
  return matches(plan.root, tree);
};

/** The manifests of the shared units on `commit`, for walking past units never released. */
const sharedManifests = async (
  git: GitRunner,
  repository: { root: string; env: NodeJS.ProcessEnv },
  commit: string,
): Promise<Map<string, Manifest>> => {
  const found = (await git(["ls-tree", "-r", "-z", commit, "--", SKILLS_DIR, AGENTS_DIR]))
    .split("\0")
    .flatMap((record) => {
      const match = /^\d+ blob ([0-9a-f]+)\t((?:skills|agents)\/[^/]+)\/nori\.json$/.exec(record);
      return match === null ? [] : [{ sha: match[1] ?? "", unitPath: match[2] ?? "" }];
    });
  const contents = await readBlobs(
    repository.root,
    repository.env,
    found.map((entry) => entry.sha),
  );
  const manifests = new Map<string, Manifest>();
  found.forEach(({ unitPath }, index) => {
    const parsed = readManifest(contents[index]?.toString("utf8") ?? "");
    if (parsed.value !== null) manifests.set(unitPath, parsed.value);
  });
  return manifests;
};

/** Who a release records as its author: `login` in the trailer, `name` and `email` in Git. */
export type Actor = { login: string; name: string; email: string };

/** A value safe on one line of a commit or tag message. */
const sanitize = (value: string): string =>
  (value.split(/[\r\n]/)[0] ?? "").replace(/[<>]/g, "").trim();
const authoredBy = (subject: string, actor: Actor): string =>
  `${subject}\n\nNori-Author: ${sanitize(actor.login)}\n`;
const identityOf = (actor: Actor): Identity => ({
  name: sanitize(actor.name),
  email: sanitize(actor.email),
});

export type BuildResult =
  | {
      kind: "released";
      unit: string;
      version: string;
      tag: string;
      commit: string;
      /** False when the tag was already there, built from the same inputs. */
      created: boolean;
      /** Copied units left out because the skillset has its own of that name. */
      warnings: Array<string>;
    }
  | { kind: "invalid_unit"; unit: string }
  | { kind: "skillset_member"; unit: string; skillset: string }
  | { kind: "source_missing"; source: string }
  | { kind: "unit_not_found"; unit: string }
  | { kind: "manifest_invalid"; unit: string; messages: Array<string> }
  | { kind: "unresolved"; unpublished: Array<string>; messages: Array<string> }
  | { kind: "version_conflict"; tag: string; commit: string };

/**
 * Builds one unit's release in `repository`: reads its manifest at `source`'s commit C, resolves
 * the dependency closure from the release tags under `releases`, and creates a commit whose only parent is C and an
 * annotated tag on it. No branch is written.
 *
 * An existing tag is a replay when its commit has C as its only parent and exactly the planned
 * tree, and a version conflict otherwise. A replay writes nothing. The unit's own tag is always
 * looked up in `refs/tags/`, where it is created.
 */
export const buildRelease = async (input: {
  repository: { root: string; env: NodeJS.ProcessEnv };
  source: string;
  /** The ref namespace whose tags are the releases dependencies resolve to, ending in `/`. */
  releases: string;
  unit: string;
  actor: Actor;
}): Promise<BuildResult> => {
  const { repository, actor } = input;
  const unit = parseUnitPath(input.unit);
  if (unit === null) return { kind: "invalid_unit", unit: input.unit };
  if (unit.parent !== null)
    return { kind: "skillset_member", unit: unit.path, skillset: unit.parent };

  const git = gitRunner(repository.root, repository.env);
  const objects = gitObjects(git);
  const head = await objects.resolve(input.source);
  if (head === null) return { kind: "source_missing", source: input.source };

  const source = await objects.file(`${unit.path}/${MANIFEST_FILE}`, head);
  if (source === null) return { kind: "unit_not_found", unit: unit.path };
  const parsed = readManifest(source);
  const manifest = parsed.value;
  if (manifest === null)
    return { kind: "manifest_invalid", unit: unit.path, messages: parsed.messages };
  if (manifest.name !== unit.name || manifest.type !== unit.type)
    return {
      kind: "manifest_invalid",
      unit: unit.path,
      messages: [`it describes the ${manifest.type} ${manifest.name}, not the ${unit.type} there`],
    };
  const version = manifest.version;
  const tag = formatTag(unit.path, version);
  if (tag === null) return { kind: "invalid_unit", unit: unit.path };

  /** An existing release commit, when it was built on this same head. */
  const releasedOnHead = async (existing: string): Promise<CommitObject | null> => {
    const found = await objects.commitObject(existing);
    return found !== null && found.parents.length === 1 && found.parents[0] === head ? found : null;
  };
  const already = await objects.resolve(`refs/tags/${tag}`);
  const alreadyOnHead = already === null ? null : await releasedOnHead(already);
  if (already !== null && alreadyOnHead === null)
    return { kind: "version_conflict", tag, commit: already };

  const { resolved, unpublished, diagnostics } = await resolveClosure({
    unitPath: unit.path,
    manifest,
    catalog: tagCatalog(objects, input.releases),
    mainManifests: await sharedManifests(git, repository, head),
  });
  if (resolved === null)
    return {
      kind: "unresolved",
      unpublished,
      messages: diagnostics.map((finding) => finding.message),
    };

  const plan = await planRelease(objects, {
    unit,
    commit: head,
    dependencies:
      unit.type === "skillset"
        ? Object.entries(resolved).map(([unitPath, entry]) => ({ unitPath, commit: entry.sha }))
        : [],
  });
  const released = (commit: string, created: boolean): BuildResult => ({
    kind: "released",
    unit: unit.path,
    version,
    tag,
    commit,
    created,
    warnings: plan.warnings,
  });
  const settle = async (existing: string, found: CommitObject | null): Promise<BuildResult> =>
    found !== null && (await matchesRelease(objects, plan, found.tree))
      ? released(existing, false)
      : { kind: "version_conflict", tag, commit: existing };

  if (already !== null) return settle(already, alreadyOnHead);

  const commit = await objects.createCommit({
    tree: await writeRelease(objects, plan),
    parents: [head],
    message: authoredBy(`Release ${unit.path} ${version}`, actor),
    author: identityOf(actor),
  });
  const outcome = await objects.createTag({
    name: tag,
    commit,
    message: authoredBy(tag, actor),
    tagger: identityOf(actor),
  });
  if (outcome === "exists") {
    const raced = await objects.resolve(`refs/tags/${tag}`);
    return raced === null
      ? { kind: "version_conflict", tag, commit }
      : settle(raced, await releasedOnHead(raced));
  }
  return released(commit, true);
};
