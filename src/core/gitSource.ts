import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import semver from "semver";

import { isGitUrl, registrarCredentialConfig } from "./gitRemote.js";
import { parseManifest, scriptsProblem, type Manifest } from "./manifest.js";
import { validateUnitName } from "./names.js";
import { readSkillsetAt, type Skillset } from "./skillset.js";

export type SourceIdentity = {
  name: string;
  version: string;
  sha?: string;
  mode: "local" | "published";
};
type Files = Map<string, Buffer>;
/** `executables` holds the paths in `files` that Git records as executable (mode 100755). */
type Source = { files: Files; executables: Set<string>; problems: string[] };

/** Where a shared unit's folder lives, and where a skillset carries its copy. */
const SHARED_DIRS = ["skills", "agents"] as const;
type SharedDir = (typeof SHARED_DIRS)[number];

/** Registrar unit names must be legal individual Git ref components. */
export const validSegment = (value: string): boolean =>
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
const unitParts = (unit: string): { name: string; kind: "skillsets" | SharedDir } => {
  const [kind, name, extra] = unit.split("/");
  if (
    (kind !== "skillsets" && kind !== "skills" && kind !== "agents") ||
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

/** A unit's manifest, checked against the name and type its path gives it. */
const manifestOf = (unit: string, files: Files, version?: string): Manifest => {
  const bytes = files.get("nori.json");
  if (bytes === undefined) throw new Error(`Missing manifest ${unit}/nori.json`);
  const parsed = parseManifest(parseSourceJson(bytes, `${unit}/nori.json`));
  if (!parsed.ok) throw new Error(`Invalid manifest ${unit}/nori.json: ${parsed.message}`);
  const scripts = scriptsProblem(parsed.value);
  if (scripts !== null) throw new Error(`Invalid manifest ${unit}: ${scripts}`);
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

/** The unit folders under a skillset's `skills/` and `agents/`: every folder that is not hidden. */
const unitFolders = (files: Files): Array<{ dir: SharedDir; name: string }> => {
  const found = new Map<string, { dir: SharedDir; name: string }>();
  for (const relative of files.keys()) {
    const [dir, name, rest] = relative.split("/");
    if (
      (dir === "skills" || dir === "agents") &&
      name !== undefined &&
      !name.startsWith(".") &&
      rest !== undefined
    )
      found.set(`${dir}/${name}`, { dir, name });
  }
  return [...found.values()];
};

/** A single batch reads all blobs for a unit, preserving binary bytes for diagnostics. */
export const readBlobs = (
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

/** An environment in which Git reads only the repository this invocation names. */
export const isolatedGitEnv = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv => {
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
  return gitEnv;
};

/** Runs one Git command in a repository and answers its stdout. */
export type GitRunner = (
  args: Array<string>,
  input?: string,
  env?: NodeJS.ProcessEnv,
) => Promise<string>;

/**
 * A Git runner for `dir`, which can feed a command its standard input. A failure carries Git's
 * stderr as its message and the exit status as `exitCode`.
 */
export const gitRunner =
  (dir: string, env: NodeJS.ProcessEnv, config: Array<string> = []): GitRunner =>
  (args, input, extra) =>
    new Promise((resolve, reject) => {
      const child = spawn("git", [...config.flatMap((item) => ["-c", item]), "-C", dir, ...args], {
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

const gitIn = (dir: string, env: NodeJS.ProcessEnv, config: string[] = []) => {
  const run = gitRunner(dir, env, config);
  return async (...args: string[]): Promise<string> => (await run(args)).trimEnd();
};

/** The root of the checkout `repository` names, refusing anything else. */
export const checkoutRoot = async (repository: string, env: NodeJS.ProcessEnv): Promise<string> => {
  const root = path.resolve(repository);
  const git = gitIn(root, env);
  const inside = await git("rev-parse", "--is-inside-work-tree").catch(() => "false");
  if (inside !== "true")
    throw new Error(`${root} is not a Git checkout; select a backing repository through config`);
  const top = await git("rev-parse", "--show-toplevel");
  if ((await fs.realpath(root)) !== (await fs.realpath(top)))
    throw new Error(`Repository must name the checkout root: ${top}`);
  return root;
};

/**
 * A checkout's `origin` remote, else its first remote, with its URL; a relative path is resolved
 * against the checkout. Null for a checkout without remotes, which is its own repository.
 */
export const checkoutRemote = async (
  root: string,
  env: NodeJS.ProcessEnv,
): Promise<{ name: string; url: string } | null> => {
  const git = gitIn(root, env);
  const remotes = (await git("remote")).split("\n").filter(Boolean);
  const name = remotes.includes("origin") ? "origin" : remotes[0];
  if (name === undefined) return null;
  const url = await git("remote", "get-url", name);
  return { name, url: isGitUrl(url) ? url : path.resolve(root, url) };
};

/**
 * Where releases are read from: a Git URL as given, or a checkout's remote (see
 * `checkoutRemote`). A checkout without remotes is its own repository.
 */
const remoteOf = async (
  repository: string,
  env: NodeJS.ProcessEnv,
): Promise<{ url: string; config: string[] }> => {
  if (isGitUrl(repository)) return { url: repository, config: [] };
  const root = await checkoutRoot(repository, env);
  const remote = await checkoutRemote(root, env);
  if (remote === null) return { url: root, config: [] };
  return { url: remote.url, config: await transportConfig(gitIn(root, env)) };
};

/**
 * The checkout's own settings for reaching its remote — HTTP headers and proxies, credential
 * helpers, SSH commands — so a read from a scratch repository authenticates as the checkout would.
 */
const transportConfig = async (git: ReturnType<typeof gitIn>): Promise<string[]> => {
  const listed = await git(
    "config",
    "--local",
    "--null",
    "--get-regexp",
    "^(http\\..*|credential\\..*|core\\.sshcommand|ssh\\..*)$",
  ).catch((error: { exitCode?: number }) => {
    // Exit status 1 means nothing matched.
    if (error.exitCode === 1) return "";
    throw error;
  });
  return listed
    .split("\0")
    .filter(Boolean)
    .map((entry) => {
      const newline = entry.indexOf("\n");
      return newline < 0 ? entry : `${entry.slice(0, newline)}=${entry.slice(newline + 1)}`;
    });
};

/** Only the transports a release can live behind; no remote helpers, no `ext::`. */
export const TRANSPORTS = [
  "protocol.allow=never",
  ...["file", "git", "http", "https", "ssh"].map((name) => `protocol.${name}.allow=always`),
];

/**
 * Reads a working-tree folder. A symlink on the way to it is refused; one inside it is skipped with
 * a problem, never followed. Whether a file is executable comes from the index, not the disk, so an
 * untracked file never is and a filesystem without modes changes nothing.
 */
const readWorkingTree = async (
  root: string,
  unit: string,
  env: NodeJS.ProcessEnv,
): Promise<Source | null> => {
  const files: Files = new Map();
  const problems: string[] = [];
  let current = root;
  for (const segment of unit.split("/")) {
    current = path.join(current, segment);
    const stat = await fs.lstat(current).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (stat === null) return null;
    if (stat.isSymbolicLink() || !stat.isDirectory())
      throw new Error(`Unsafe source directory or symlink ${unit}`);
  }
  const walk = async (dir: string, prefix: string): Promise<void> => {
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
      const relative = prefix + entry.name;
      const absolute = path.join(dir, entry.name);
      if (entry.isSymbolicLink())
        problems.push(`${unit}/${relative} is a symlink, which is not followed, and was skipped`);
      else if (entry.isDirectory()) await walk(absolute, `${relative}/`);
      else if (entry.isFile()) files.set(relative, await fs.readFile(absolute));
      else problems.push(`${unit}/${relative} is unsupported and was skipped`);
    }
  };
  await walk(current, "");
  const executables = new Set<string>();
  const staged = await gitIn(root, env)("ls-files", "--stage", "-z", "--", `${unit}/`);
  for (const record of staged.split("\0")) {
    const relative = record.slice(record.indexOf("\t") + unit.length + 2);
    if (record.startsWith("100755 ") && files.has(relative)) executables.add(relative);
  }
  return { files, executables, problems };
};

/**
 * A skillset as its next release would hold it, read from the working tree: its own folder, plus
 * a copy of every shared unit in its dependency closure. A shared unit with the same name as one
 * of the skillset's own is left out, and its dependencies are still copied.
 */
const readLocal = async (root: string, unit: string, env: NodeJS.ProcessEnv): Promise<Source> => {
  const own = await readWorkingTree(root, unit, env);
  if (own === null) throw new Error(`${unit} is not in ${root}`);
  const manifest = manifestOf(unit, own.files);
  const files = new Map(own.files);
  const executables = new Set(own.executables);
  const problems = [...own.problems];
  const members = new Set(unitFolders(own.files).map(({ dir, name }) => `${dir}/${name}`));
  const queue: Array<Manifest> = [manifest];
  const visited = new Set<string>();
  for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
    for (const dir of SHARED_DIRS) {
      for (const name of Object.keys(next.dependencies?.[dir] ?? {})) {
        const shared = `${dir}/${name}`;
        if (visited.has(shared)) continue;
        visited.add(shared);
        unitParts(shared);
        const source = await readWorkingTree(root, shared, env);
        if (source === null) throw new Error(`Dependency ${shared} is not in ${root}`);
        queue.push(manifestOf(shared, source.files));
        problems.push(...source.problems);
        if (members.has(shared)) {
          problems.push(`${unit}/${shared} is used in place of ${shared}, which has the same name`);
          continue;
        }
        for (const [relative, bytes] of source.files) files.set(`${shared}/${relative}`, bytes);
        for (const relative of source.executables) executables.add(`${shared}/${relative}`);
      }
    }
  }
  return { files, executables, problems };
};

/** The latest release among exact versions: the highest stable, else the highest prerelease. */
export const latestVersion = (candidates: ReadonlyArray<string>): string | undefined => {
  const versions = candidates.filter((version) => semver.valid(version) === version);
  const stable = versions.filter((version) => semver.prerelease(version) === null);
  return (stable.length ? stable : versions).sort(semver.rcompare)[0];
};

/**
 * Reads one release: the tag's commit, fetched without history into `store`, whose tree must hold
 * nothing but the skillset's folder. Symlinks in it are skipped with a problem.
 */
const readRelease = async (
  store: string,
  env: NodeJS.ProcessEnv,
  unit: string,
  tag: string,
): Promise<Source & { commit: string }> => {
  const git = gitIn(store, env);
  const commit = await git("rev-parse", "--verify", `refs/tags/${tag}^{commit}`);
  const listed = await git("ls-tree", "-r", "-z", commit);
  const blobs: Array<{ relative: string; sha: string }> = [];
  const executables = new Set<string>();
  const problems: string[] = [];
  for (const record of listed.split("\0").filter(Boolean)) {
    const match = /^(\d+) (\w+) ([0-9a-f]+)\t([\s\S]+)$/.exec(record);
    if (match === null) throw new Error(`Invalid Git tree for ${tag}`);
    const [, mode, type, sha, full] = match;
    if (full === undefined || sha === undefined || !full.startsWith(`${unit}/`))
      throw new Error(`Release ${tag} holds ${full ?? "a file"}, outside ${unit}/`);
    const relative = full.slice(unit.length + 1);
    if (
      relative
        .split("/")
        .some((part) => part === ".." || part === "." || part === "" || part.includes("\\"))
    )
      throw new Error(`Unsafe source path ${full}`);
    if (mode === "120000") {
      problems.push(`${full} is a symlink, which is not followed, and was skipped`);
      continue;
    }
    if (type !== "blob" || !["100644", "100755"].includes(mode ?? "")) {
      problems.push(`${full} is unsupported and was skipped`);
      continue;
    }
    blobs.push({ relative, sha });
    if (mode === "100755") executables.add(relative);
  }
  const contents = await readBlobs(
    store,
    env,
    blobs.map((blob) => blob.sha),
  );
  const files: Files = new Map();
  blobs.forEach((blob, index) => {
    const bytes = contents[index];
    if (bytes !== undefined) files.set(blob.relative, bytes);
  });
  return { files, executables, problems, commit };
};

/**
 * Resolves each named skillset to a layer: the latest release, read with one tag listing and one
 * shallow fetch of that tag, or with `local` the working tree of a checkout.
 */
export const prepareSources = async (
  options: {
    repository: string;
    names: string[];
    local?: boolean;
    /** The exact release to read for a skillset, by name, instead of its latest. */
    versions?: ReadonlyMap<string, string>;
  },
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ layers: Skillset[]; identities: SourceIdentity[] }> => {
  for (const name of options.names) {
    const problems = validateUnitName(name);
    if (problems.length)
      throw new Error(`Invalid skillset name ${JSON.stringify(name)}: ${problems.join("; ")}`);
  }
  const gitEnv = isolatedGitEnv(env);
  const layers: Skillset[] = [];
  const identities: SourceIdentity[] = [];
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), "nori-source-"));
  try {
    let read: (unit: string) => Promise<Source & { version?: string; commit?: string }>;
    if (options.local) {
      if ((options.versions?.size ?? 0) > 0)
        throw new Error("layer --local reads the working tree, which has no exact releases");
      if (isGitUrl(options.repository))
        throw new Error(
          "layer --local reads the working tree of a checkout; set repository to a checkout path",
        );
      const root = await checkoutRoot(options.repository, gitEnv);
      read = (unit) => readLocal(root, unit, gitEnv);
    } else {
      const { url: remote, config } = await remoteOf(options.repository, gitEnv);
      const settings = [
        ...TRANSPORTS,
        ...config,
        ...(await registrarCredentialConfig(remote, env)),
      ];
      const stores = new Map<string, string>();
      /** A scratch repository in the remote's object format, for its release commits. */
      const storeFor = async (format: "sha1" | "sha256"): Promise<string> => {
        const existing = stores.get(format);
        if (existing !== undefined) return existing;
        const store = path.join(scratch, `releases-${format}.git`);
        await gitIn(scratch, gitEnv)(
          "init",
          "--quiet",
          "--bare",
          `--object-format=${format}`,
          store,
        );
        stores.set(format, store);
        return store;
      };
      read = async (unit) => {
        const exact = options.versions?.get(unit.slice("skillsets/".length));
        const listed = (
          await gitIn(scratch, gitEnv, settings)(
            "ls-remote",
            "--tags",
            "--refs",
            "--",
            remote,
            exact === undefined ? `refs/tags/${unit}@*` : `refs/tags/${unit}@${exact}`,
          )
        )
          .split("\n")
          .filter(Boolean)
          .map((line) => line.split("\t"));
        const prefix = `refs/tags/${unit}@`;
        const published = listed
          .map(([, ref]) => ref ?? "")
          .filter((ref) => ref.startsWith(prefix))
          .map((ref) => ref.slice(prefix.length));
        if (exact !== undefined && !published.includes(exact))
          throw new Error(`No published release ${unit}@${exact}`);
        const version = exact ?? latestVersion(published);
        if (version === undefined)
          throw new Error(`No published release tags for ${unit}; publish it or use layer --local`);
        const tag = `${unit}@${version}`;
        const object = listed.find(([, ref]) => ref === `refs/tags/${tag}`)?.[0] ?? "";
        const store = await storeFor(object.length === 64 ? "sha256" : "sha1");
        await gitIn(store, gitEnv, settings)(
          "fetch",
          "--quiet",
          "--depth=1",
          "--no-tags",
          "--",
          remote,
          `+refs/tags/${tag}:refs/tags/${tag}`,
        );
        return { ...(await readRelease(store, gitEnv, unit, tag)), version };
      };
    }

    for (const name of options.names) {
      const unit = `skillsets/${name}`;
      const source = await read(unit);
      const manifest = manifestOf(unit, source.files, source.version);
      const folder = path.join(scratch, "layers", name);
      for (const [relative, bytes] of source.files) {
        const target = path.join(folder, relative);
        await fs.mkdir(path.dirname(target), { recursive: true });
        await fs.writeFile(target, bytes);
      }
      const parsed = await readSkillsetAt(name, folder, env);
      if (!parsed.ok) throw new Error(parsed.message);
      const layer = parsed.skillset;
      layer.dir = isGitUrl(options.repository)
        ? options.repository
        : path.join(path.resolve(options.repository), unit);
      layer.problems.push(...source.problems);
      for (const skill of layer.skills)
        for (const file of skill.files)
          if (source.executables.has(`skills/${skill.name}/${file.relative}`))
            file.executable = true;
      layers.push(layer);
      identities.push({
        name,
        version: manifest.version,
        mode: options.local ? "local" : "published",
        ...(source.commit === undefined ? {} : { sha: source.commit }),
      });
    }
  } finally {
    await fs.rm(scratch, { recursive: true, force: true });
  }
  return { layers, identities };
};
