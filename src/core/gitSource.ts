import { execFile, spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

import semver from "semver";
import { z } from "zod";

import { parseManifest, type Manifest } from "./manifest.js";
import { validateUnitName } from "./names.js";
import { readSkillsetAt, type Skillset, type SkillsetUnit } from "./skillset.js";

const exec = promisify(execFile);
export type SourceIdentity = {
  name: string;
  version: string;
  sha?: string;
  mode: "local" | "published";
};
type Source = { manifest: Manifest; files: Map<string, Buffer>; problems: string[] };
type Release = { version: string; sha: string };
const exact = z.string().refine((value) => semver.valid(value) === value);
const lockSchema = z.strictObject({
  lockfileVersion: z.literal(1),
  unit: z.string(),
  version: exact,
  resolved: z.record(
    z.string(),
    z.strictObject({ version: exact, sha: z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/) }),
  ),
});
type Lock = z.infer<typeof lockSchema>;

/** Registrar unit names must be legal individual Git ref components. */
const validSegment = (value: string): boolean =>
  value !== "" &&
  !/[ ~^:?*[\\]/.test(value) &&
  ![...value].some(
    (character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
  ) &&
  !value.includes("..") &&
  !value.includes("@{") &&
  !value.startsWith(".") &&
  !value.endsWith(".") &&
  !value.endsWith(".lock");
const unitParts = (unit: string): { name: string; kind: "skillsets" | "skills" | "subagents" } => {
  const [kind, name, extra] = unit.split("/");
  if (
    (kind !== "skillsets" && kind !== "skills" && kind !== "subagents") ||
    name === undefined ||
    !validSegment(name) ||
    extra !== undefined
  )
    throw new Error(`Unsafe dependency unit path ${JSON.stringify(unit)}`);
  return { name, kind };
};
const text = (bytes: Buffer, label: string): string => {
  const value = bytes.toString("utf8");
  if (!Buffer.from(value).equals(bytes)) throw new Error(`${label} is not text`);
  return value;
};
const parseSourceJson = (bytes: Buffer, label: string): unknown => {
  try {
    return JSON.parse(text(bytes, label));
  } catch (error) {
    throw new Error(`Invalid ${label}: ${error instanceof Error ? error.message : String(error)}`, {
      cause: error,
    });
  }
};

const manifestOf = (unit: string, files: Map<string, Buffer>, version?: string): Manifest => {
  const bytes = files.get("nori.json");
  if (bytes === undefined) throw new Error(`Missing manifest ${unit}/nori.json`);
  const parsed = parseManifest(parseSourceJson(bytes, `${unit}/nori.json`));
  if (!parsed.ok) throw new Error(`Invalid manifest ${unit}/nori.json: ${parsed.message}`);
  if (parsed.value.type !== "skill" && (parsed.value.scripts?.length ?? 0) > 0)
    throw new Error(`Invalid manifest ${unit}: scripts are only allowed on a skill`);
  const { name, kind } = unitParts(unit);
  const type = kind === "skillsets" ? "skillset" : kind === "skills" ? "skill" : "subagent";
  if (
    parsed.value.name !== name ||
    parsed.value.type !== type ||
    (version !== undefined && parsed.value.version !== version)
  )
    throw new Error(`Manifest identity or version mismatch for ${unit}@${version ?? "local"}`);
  return parsed.value;
};
const lockOf = (unit: string, source: Source): Lock => {
  const bytes = source.files.get("nori.lock");
  if (bytes === undefined)
    throw new Error(`Missing ${unit}/nori.lock; generate a dependency lock before publishing`);
  const parsed = lockSchema.safeParse(parseSourceJson(bytes, `${unit}/nori.lock`));
  if (!parsed.success)
    throw new Error(`Invalid nori.lock for ${unit}: ${z.prettifyError(parsed.error)}`);
  if (parsed.data.unit !== unit || parsed.data.version !== source.manifest.version)
    throw new Error(`Lock identity/version mismatch for ${unit}`);
  return parsed.data;
};

/** A single batch reads all blobs for a unit, preserving binary bytes for diagnostics. */
const readBlobs = (
  repository: string,
  env: NodeJS.ProcessEnv,
  hashes: string[],
): Promise<Buffer[]> =>
  new Promise((resolve, reject) => {
    if (hashes.length === 0) {
      resolve([]);
      return;
    }
    const child = spawn("git", ["-C", repository, "cat-file", "--batch"], {
      env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    const chunks: Buffer[] = [];
    const errors: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => errors.push(chunk));
    child.on("error", reject);
    child.stdin.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) {
        reject(new Error(`Git object read failed: ${Buffer.concat(errors).toString()}`));
        return;
      }
      const bytes = Buffer.concat(chunks);
      const result: Buffer[] = [];
      let offset = 0;
      for (const hash of hashes) {
        const end = bytes.indexOf(10, offset);
        const header = bytes.subarray(offset, end).toString();
        const match = /^([0-9a-f]+) blob ([0-9]+)$/.exec(header);
        if (end < 0 || match?.[1] !== hash || match[2] === undefined) {
          reject(new Error(`Invalid Git blob response for ${hash}`));
          return;
        }
        const size = Number(match[2]);
        offset = end + 1;
        if (offset + size >= bytes.length) {
          reject(new Error(`Incomplete Git blob ${hash}`));
          return;
        }
        result.push(bytes.subarray(offset, offset + size));
        offset += size + 1;
      }
      resolve(result);
    });
    child.stdin.end(`${hashes.join("\n")}\n`);
  });

/** Resolves immutable releases or an explicit working tree without switching the checkout. */
export const prepareSources = async (
  options: { repository: string; names: string[]; local?: boolean },
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ layers: Skillset[]; identities: SourceIdentity[] }> => {
  for (const name of options.names) {
    const problems = validateUnitName(name);
    if (problems.length)
      throw new Error(`Invalid skillset name ${JSON.stringify(name)}: ${problems.join("; ")}`);
  }
  const repository = path.resolve(options.repository);
  const gitEnv: NodeJS.ProcessEnv = {
    ...env,
    GIT_TERMINAL_PROMPT: "0",
    GIT_NO_REPLACE_OBJECTS: "1",
  };
  // Repository selection belongs to this invocation, including when launched from a Git hook.
  for (const key of [
    "GIT_DIR",
    "GIT_COMMON_DIR",
    "GIT_WORK_TREE",
    "GIT_INDEX_FILE",
    "GIT_OBJECT_DIRECTORY",
    "GIT_ALTERNATE_OBJECT_DIRECTORIES",
    "GIT_NAMESPACE",
  ])
    delete gitEnv[key];
  const git = async (...args: string[]): Promise<string> =>
    (
      await exec("git", ["-C", repository, ...args], { env: gitEnv, maxBuffer: 64 * 1024 * 1024 })
    ).stdout.trimEnd();
  if ((await git("rev-parse", "--is-inside-work-tree")) !== "true")
    throw new Error(
      `${repository} is not a Git checkout; select a backing repository through config`,
    );
  const top = await git("rev-parse", "--show-toplevel");
  if ((await fs.realpath(repository)) !== (await fs.realpath(top)))
    throw new Error(`Repository must name the checkout root: ${top}`);
  if (!options.local) {
    const remotes = (await git("remote")).split("\n").filter(Boolean);
    const remote = remotes.includes("origin") ? "origin" : remotes[0];
    if (remote !== undefined)
      await git("fetch", "--no-recurse-submodules", remote, "refs/tags/*:refs/tags/*");
  }
  const releases = new Map<string, Map<string, string>>();
  if (!options.local) {
    const refs = await git(
      "for-each-ref",
      "--format=%(refname:strip=2)%09%(objectname)%09%(*objectname)",
      "refs/tags/",
    );
    for (const row of refs.split("\n")) {
      const [tag, object, peeled] = row.split("\t");
      if (tag === undefined || object === undefined) continue;
      const at = tag.lastIndexOf("@");
      const unit = tag.slice(0, at);
      const version = tag.slice(at + 1);
      if (at <= 0 || semver.valid(version) !== version) continue;
      const versions = releases.get(unit) ?? new Map<string, string>();
      versions.set(version, peeled || object);
      releases.set(unit, versions);
    }
  }
  const commits = new Map<string, Promise<string>>();
  const releaseCommit = async (unit: string, version: string): Promise<string | undefined> => {
    const object = releases.get(unit)?.get(version);
    if (object === undefined) return undefined;
    let resolved = commits.get(object);
    if (resolved === undefined) {
      resolved = git("rev-parse", "--verify", `${object}^{commit}`);
      commits.set(object, resolved);
    }
    return resolved;
  };
  const latest = async (unit: string): Promise<Release> => {
    const versions = [...(releases.get(unit)?.keys() ?? [])];
    const stable = versions.filter((version) => semver.prerelease(version) === null);
    const version = (stable.length ? stable : versions).sort(semver.rcompare)[0];
    if (version === undefined)
      throw new Error(`No published release tags for ${unit}; publish it or use layer --local`);
    return { version, sha: (await releaseCommit(unit, version)) as string };
  };
  const sources = new Map<string, Promise<Source>>();
  const read = (unit: string, release?: Release): Promise<Source> => {
    unitParts(unit);
    const key = `${release?.sha ?? "local"}:${release?.version ?? "local"}:${unit}`;
    const previous = sources.get(key);
    if (previous !== undefined) return previous;
    const pending = (async (): Promise<Source> => {
      const files = new Map<string, Buffer>();
      const problems: string[] = [];
      if (release === undefined) {
        let current = repository;
        for (const segment of unit.split("/")) {
          current = path.join(current, segment);
          const stat = await fs.lstat(current);
          if (stat.isSymbolicLink() || !stat.isDirectory())
            throw new Error(`Unsafe source directory or symlink ${unit}`);
        }
        const walk = async (dir: string, prefix: string): Promise<void> => {
          for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
            const relative = prefix + entry.name;
            const absolute = path.join(dir, entry.name);
            if (entry.isSymbolicLink())
              throw new Error(`Unsafe source symlink ${unit}/${relative}`);
            if (entry.isDirectory()) await walk(absolute, `${relative}/`);
            else if (entry.isFile()) files.set(relative, await fs.readFile(absolute));
            else problems.push(`${unit}/${relative} is unsupported and was skipped`);
          }
        };
        await walk(current, "");
      } else {
        const listed = await git("ls-tree", "-r", "-z", release.sha, "--", `${unit}/`);
        const blobs: Array<{ relative: string; sha: string }> = [];
        for (const record of listed.split("\0").filter(Boolean)) {
          const match = /^(\d+) (\w+) ([0-9a-f]+)\t([\s\S]+)$/.exec(record);
          if (match === null) throw new Error(`Invalid Git tree for ${unit}`);
          const [, mode, type, sha, full] = match;
          if (full === undefined || sha === undefined || !full.startsWith(`${unit}/`))
            throw new Error(`Unsafe source path in ${unit}`);
          const relative = full.slice(unit.length + 1);
          if (
            relative
              .split("/")
              .some((part) => part === ".." || part === "." || part === "" || part.includes("\\"))
          )
            throw new Error(`Unsafe source path ${full}`);
          if (mode === "120000") throw new Error(`Unsafe published source symlink ${full}`);
          if (type !== "blob" || !["100644", "100755"].includes(mode ?? "")) {
            problems.push(`${full} is unsupported and was skipped`);
            continue;
          }
          blobs.push({ relative, sha });
        }
        const contents = await readBlobs(
          repository,
          gitEnv,
          blobs.map((blob) => blob.sha),
        );
        blobs.forEach((blob, index) => {
          const bytes = contents[index];
          if (bytes !== undefined) files.set(blob.relative, bytes);
        });
      }
      return { files, problems, manifest: manifestOf(unit, files, release?.version) };
    })();
    sources.set(key, pending);
    return pending;
  };

  const layers: Skillset[] = [];
  const identities: SourceIdentity[] = [];
  for (const name of options.names) {
    const unit = `skillsets/${name}`;
    const release = options.local ? undefined : await latest(unit);
    const root = await read(unit, release);
    const lock = options.local ? undefined : lockOf(unit, root);
    const dependencies = new Map<string, Source>();
    const visited = new Set([unit]);
    const visit = async (from: string, source: Source): Promise<void> => {
      for (const tree of ["skills", "subagents"] as const) {
        for (const [dependency, floor] of Object.entries(
          source.manifest.dependencies?.[tree] ?? {},
        )) {
          const dep = `${tree}/${dependency}`;
          unitParts(dep);
          if (dep === unit) {
            root.problems.push(`${unit} is in its own dependency closure and is left out`);
            continue;
          }
          const pin = lock?.resolved[dep];
          if (lock !== undefined && pin === undefined)
            throw new Error(`Incomplete lock closure: ${from} requires ${dep}`);
          if (pin !== undefined && (await releaseCommit(dep, pin.version)) !== pin.sha)
            throw new Error(
              `Locked dependency ${dep}@${pin.version} has an inconsistent release tag/commit mapping`,
            );
          const target = await read(dep, pin);
          if (!semver.gte(target.manifest.version, floor))
            throw new Error(
              `Dependency floor unsatisfied: ${from} requires ${dep} ${floor}, resolved ${target.manifest.version}`,
            );
          if (!visited.has(dep)) {
            visited.add(dep);
            dependencies.set(dep, target);
            await visit(dep, target);
          }
        }
      }
    };
    await visit(unit, root);
    for (const dep of Object.keys(lock?.resolved ?? {}))
      if (!dependencies.has(dep))
        throw new Error(`Extraneous lock dependency ${dep} outside ${unit}'s closure`);

    const temp = await fs.mkdtemp(path.join(os.tmpdir(), "nori-source-"));
    try {
      for (const [relative, bytes] of root.files) {
        const target = path.join(temp, relative);
        await fs.mkdir(path.dirname(target), { recursive: true });
        await fs.writeFile(target, bytes);
      }
      const parsed = await readSkillsetAt(name, temp, env);
      if (!parsed.ok) throw new Error(parsed.message);
      const layer = parsed.skillset;
      layer.dir = path.join(repository, unit);
      layer.problems.push(...root.problems);
      // A repository's dependency units are siblings, never a flattened cache tree inside the root.
      layer.skills = layer.skills.filter((entry) => entry.origin === "inlined");
      layer.subagents = layer.subagents.filter((entry) => entry.origin === "inlined");
      for (const [dep, source] of dependencies) {
        const { name: depName, kind } = unitParts(dep);
        const files: SkillsetUnit["files"] = [];
        for (const [relative, bytes] of source.files) {
          if (relative === "nori.json" || relative === "nori.lock") continue;
          const contents = bytes.toString("utf8");
          if (!Buffer.from(contents).equals(bytes)) {
            layer.problems.push(
              `${dep}/${relative} is not text, which nori-skillsets cannot compile, so it was skipped`,
            );
            continue;
          }
          files.push({ relative, contents });
        }
        const entryFile = kind === "skills" ? "SKILL.md" : "SUBAGENT.md";
        if (!files.some((file) => file.relative === entryFile))
          throw new Error(`Dependency ${dep} has no ${entryFile}`);
        const entries = kind === "skills" ? layer.skills : layer.subagents;
        if (entries.some((entry) => entry.name === depName))
          layer.problems.push(
            `${dep} is both authored here and a dependency; the authored copy compiles`,
          );
        else
          entries.push({
            name: depName,
            version: source.manifest.version,
            origin: "dependency",
            files: files.sort((a, b) => a.relative.localeCompare(b.relative)),
          });
        layer.problems.push(...source.problems);
      }
      layers.push(layer);
      identities.push({
        name,
        version: root.manifest.version,
        mode: options.local ? "local" : "published",
        ...(release === undefined ? {} : { sha: release.sha }),
      });
    } finally {
      await fs.rm(temp, { recursive: true, force: true });
    }
  }
  return { layers, identities };
};
