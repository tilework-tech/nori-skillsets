/**
 * `migrate-v1`: copy an organization's v1 registry (latest versions only) into its v2 repository.
 *
 * Three modes, never combined:
 *
 * - `--dry-run` reads v1 and the checkout and prints the per-unit plan. It writes nothing.
 * - default: writes the plan onto a branch of the checkout as one commit (nothing when the plan
 *   changes nothing); `--submit` then pushes that branch and, on GitHub, opens a pull request.
 *   `main` is never written or pushed.
 * - `--release`: after the branch is merged, publishes every migrated unit through the logged-in
 *   v2 registrar, shared skills and agents before the skillsets that depend on them.
 */

import fs from "node:fs/promises";
import path from "node:path";

import { loadConfig } from "../core/config.js";
import { isGitUrl, repositoryLocation } from "../core/gitRemote.js";
import {
  TRANSPORTS,
  checkoutRemote,
  checkoutRoot,
  gitRunner,
  isolatedGitEnv,
  type GitRunner,
} from "../core/gitSource.js";
import {
  PROVENANCE_FILE,
  planMigration,
  treeDigest,
  type PlanEntry,
  type Provenance,
  type UnitFiles,
} from "../core/migrateV1.js";
import { parseManifest } from "../core/manifest.js";
import { publishToRegistrar } from "../core/registrar.js";
import { compareRelease } from "../core/release.js";
import { isExecutable, markExecutable } from "../core/tar.js";
import {
  V1ReadError,
  readV1Snapshot,
  resolveV1Credentials,
  type Fetcher,
} from "../core/v1Registrar.js";
import { fetchReleases, remoteReleaseRefs } from "./release.js";

export type MigrateOptions = {
  checkout?: string;
  v1Registrar?: string;
  branch?: string;
  base?: string;
  dryRun?: boolean;
  submit?: boolean;
  release?: boolean;
  overwrite?: boolean;
};

export type MigrateResult =
  | {
      ok: true;
      mode: "dry-run" | "write" | "release";
      registrar?: string;
      checkout: string;
      branch?: string;
      commit?: string | null;
      plan: Array<PlanSummary>;
      pushed?: { remote: string; branch: string } | null;
      pullRequest?: { url: string; number: number; created: boolean } | null;
      next: Array<string>;
      released?: Array<Released>;
    }
  | { ok: false; code: string; message: string; usage: boolean };

export type PlanSummary = {
  unit: string;
  status: PlanEntry["status"];
  v1: PlanEntry["v1"];
  reasons: Array<string>;
  warnings: Array<string>;
};

export const DEFAULT_BRANCH = "nori/migrate-v1";

const failure = (code: string, message: string, usage = false): MigrateResult => ({
  ok: false,
  code,
  message,
  usage,
});

const summarize = (entry: PlanEntry): PlanSummary => ({
  unit: entry.unit,
  status: entry.status,
  v1: entry.v1,
  reasons: entry.reasons,
  warnings: entry.warnings,
});

const exists = async (file: string): Promise<boolean> =>
  fs.stat(file).then(
    () => true,
    () => false,
  );

/** Every file under `dir`, relative to it; symlinks are not followed. */
const readFolder = async (dir: string): Promise<UnitFiles | undefined> => {
  if (!(await exists(dir))) return undefined;
  const files: UnitFiles = new Map();
  const walk = async (relative: string): Promise<void> => {
    for (const entry of await fs.readdir(path.join(dir, relative), { withFileTypes: true })) {
      const child = relative === "" ? entry.name : `${relative}/${entry.name}`;
      if (entry.isDirectory()) await walk(child);
      else if (entry.isFile()) {
        const full = path.join(dir, child);
        const bytes = await fs.readFile(full);
        if (((await fs.stat(full)).mode & 0o111) !== 0) markExecutable(bytes);
        files.set(child, bytes);
      }
    }
  };
  await walk("");
  return files;
};

const readProvenance = async (root: string): Promise<Provenance> => {
  try {
    const parsed = JSON.parse(
      await fs.readFile(path.join(root, PROVENANCE_FILE), "utf8"),
    ) as Provenance;
    if (parsed.version === 1 && typeof parsed.units === "object") return parsed;
  } catch {
    // absent or unreadable: treated as a first run
  }
  return { version: 1, units: {} };
};

const resolveCheckout = async (
  options: MigrateOptions,
  env: NodeJS.ProcessEnv,
  cwd: string,
): Promise<string | MigrateResult> => {
  if (options.checkout !== undefined) return path.resolve(cwd, options.checkout);
  const config = await loadConfig(env);
  if (!config.ok) return failure(config.code, config.message);
  const repository = config.config.repository?.[0];
  if (repository === undefined || isGitUrl(repository))
    return failure(
      "CHECKOUT_REQUIRED",
      "migrate-v1 writes into a checkout of the org's v2 repository: pass --checkout <path> " +
        "(clone it first with `nori-skillsets clone`).",
      true,
    );
  return repositoryLocation(repository);
};

/** Release tags the checkout knows, local and mirrored from its remote. */
const knownTags = async (git: GitRunner): Promise<Set<string>> => {
  const listed = await git([
    "for-each-ref",
    "--format=%(refname)",
    "refs/tags/",
    "refs/nori/remote-tags/",
  ]);
  return new Set(
    listed
      .split("\n")
      .filter(Boolean)
      .map((ref) =>
        ref.replace(/^refs\/tags\//, "").replace(/^refs\/nori\/remote-tags\/[^/]+\//, ""),
      ),
  );
};

const planLine = (entry: PlanSummary): string =>
  `${entry.status.padEnd(14)} ${entry.unit}@${entry.v1.version}`;

/** The plan as text: one line per unit, then its reasons and warnings indented under it. */
export const planLines = (plan: ReadonlyArray<PlanSummary>): Array<string> => {
  const lines: Array<string> = [];
  for (const entry of plan) {
    lines.push(planLine(entry));
    for (const reason of entry.reasons) lines.push(`    ! ${reason}`);
    for (const warning of entry.warnings) lines.push(`    ~ ${warning}`);
  }
  const counts = new Map<string, number>();
  for (const entry of plan) counts.set(entry.status, (counts.get(entry.status) ?? 0) + 1);
  lines.push(
    `Plan: ${["create", "update", "unchanged", "cannot-convert", "skipped"]
      .map((status) => `${counts.get(status) ?? 0} ${status}`)
      .join(", ")}.`,
  );
  return lines;
};

/** A Markdown description of the run, used as the commit body and the pull request body. */
const markdownPlan = (registrar: string, plan: ReadonlyArray<PlanSummary>): string => {
  const rows = plan.map(
    (entry) =>
      `| \`${entry.unit}\` | ${entry.v1.version} | ${entry.status} | ${[
        ...entry.reasons,
        ...entry.warnings,
      ]
        .join("<br>")
        .replace(/\|/g, "\\|")} |`,
  );
  return [
    `Migrated from the v1 registry ${registrar} (latest versions only) by \`nori-skillsets migrate-v1\`.`,
    "",
    "| Unit | v1 version | Status | Notes |",
    "| --- | --- | --- | --- |",
    ...rows,
    "",
    "After this merges, release in dependency order with `nori-skillsets migrate-v1 --release` " +
      "(or the registrar's Publish action), shared skills and agents first.",
  ].join("\n");
};

const githubRepository = (url: string): { owner: string; repo: string } | null => {
  const match = /github\.com[:/]([^/]+)\/([^/]+?)(?:\.git)?\/?$/.exec(url);
  return match === null ? null : { owner: match[1] as string, repo: match[2] as string };
};

const githubToken = (env: NodeJS.ProcessEnv): string | undefined =>
  env.GITHUB_TOKEN?.trim() || env.GH_TOKEN?.trim() || undefined;

const openPullRequest = async (
  target: { owner: string; repo: string },
  branch: string,
  base: string,
  title: string,
  body: string,
  env: NodeJS.ProcessEnv,
  fetcher: Fetcher,
): Promise<{ url: string; number: number; created: boolean } | string> => {
  const token = githubToken(env);
  if (token === undefined) return "set GITHUB_TOKEN or GH_TOKEN to open the pull request";
  const api = (env.NORI_GITHUB_API_URL ?? "https://api.github.com").replace(/\/+$/, "");
  const headers = {
    authorization: `Bearer ${token}`,
    accept: "application/vnd.github+json",
    "content-type": "application/json",
  };
  const created = await fetcher(`${api}/repos/${target.owner}/${target.repo}/pulls`, {
    method: "POST",
    headers,
    body: JSON.stringify({ title, head: branch, base, body }),
  });
  if (created.ok) {
    const pr = (await created.json()) as { html_url: string; number: number };
    return { url: pr.html_url, number: pr.number, created: true };
  }
  // 422 means a pull request for this branch is already open: report that one.
  if (created.status === 422) {
    const open = await fetcher(
      `${api}/repos/${target.owner}/${target.repo}/pulls?state=open&head=${encodeURIComponent(`${target.owner}:${branch}`)}`,
      { headers },
    );
    if (open.ok) {
      const [pr] = (await open.json()) as Array<{ html_url: string; number: number }>;
      if (pr !== undefined) return { url: pr.html_url, number: pr.number, created: false };
    }
  }
  return `GitHub answered HTTP ${created.status} when opening the pull request`;
};

const UNIT_ROOTS = ["skills", "agents", "skillsets"] as const;

type Released = { unit: string; ok: boolean; detail: string };

/** The shared units a checkout's unit declares, as unit paths. */
const declaredUnits = async (root: string, unit: string): Promise<Array<string>> => {
  const source = await fs.readFile(path.join(root, unit, "nori.json"), "utf8").catch(() => null);
  if (source === null) return [];
  const manifest = parseManifest(JSON.parse(source));
  if (!manifest.ok) return [];
  return (["skills", "agents"] as const).flatMap((kind) =>
    Object.keys(manifest.value.dependencies?.[kind] ?? {}).map((name) => `${kind}/${name}`),
  );
};

/** The units in the given order, except that each one follows the units it depends on. */
const dependenciesFirst = async (
  root: string,
  units: ReadonlyArray<string>,
): Promise<Array<string>> => {
  const ordered = new Set<string>();
  const visiting = new Set<string>();
  const visit = async (unit: string): Promise<void> => {
    if (visiting.has(unit) || !units.includes(unit)) return;
    visiting.add(unit);
    for (const dependency of await declaredUnits(root, unit)) await visit(dependency);
    ordered.add(unit);
  };
  for (const unit of units) await visit(unit);
  return [...ordered];
};

const releaseMigrated = async (
  root: string,
  gitEnv: NodeJS.ProcessEnv,
  git: GitRunner,
  env: NodeJS.ProcessEnv,
  fetcher: Fetcher,
): Promise<MigrateResult> => {
  const current = (
    await git(["symbolic-ref", "--quiet", "--short", "HEAD"]).catch(() => "")
  ).trim();
  if (current !== "main")
    return failure(
      "NOT_ON_MAIN",
      `--release publishes what main holds; check out main (now ${current || "detached"}) after the migration branch merged`,
    );
  const provenance = await readProvenance(root);
  const recorded = Object.keys(provenance.units).sort(
    (a, b) =>
      UNIT_ROOTS.indexOf(a.split("/")[0] as (typeof UNIT_ROOTS)[number]) -
        UNIT_ROOTS.indexOf(b.split("/")[0] as (typeof UNIT_ROOTS)[number]) || a.localeCompare(b),
  );
  if (recorded.length === 0)
    return failure(
      "NOTHING_MIGRATED",
      `main has no ${PROVENANCE_FILE}; merge the migration branch first`,
    );

  const remote = await checkoutRemote(root, gitEnv);
  if (remote === null)
    return failure("NO_REMOTE", `${root} has no remote to compare its releases with`);

  /** Publishes a unit unless the remote already has its release, or one that cannot stand. */
  const settle = async (unit: string): Promise<Released> => {
    const refused = (detail: string) => ({ unit, ok: false, detail });
    const existing = await compareRelease({
      repository: { root, env: gitEnv },
      ...remoteReleaseRefs(remote.name),
      unit,
    });
    switch (existing.kind) {
      case "current":
        return { unit, ok: true, detail: `already released ${existing.tag}` };
      case "changed":
        return refused(
          `${existing.tag} is already released with other content; raise the version in ${unit}/nori.json on main`,
        );
      case "outdated":
        return refused(
          `${existing.tag} still ships ${existing.dependencies
            .map(({ unit: dependency, released, latest }) =>
              released === null
                ? `no ${dependency}, now released at ${latest}`
                : latest === null
                  ? `${dependency} ${released}, no longer a dependency`
                  : `${dependency} ${released}, now released at ${latest}`,
            )
            .join("; ")}. Raise the version in ${unit}/nori.json on main to release it again`,
        );
      case "unresolved":
        return refused(
          `${existing.tag} is released, but its dependencies no longer resolve: ${existing.messages.join("; ")}`,
        );
      case "none": {
        const result = await publishToRegistrar({ unit }, env, fetcher);
        return result.ok
          ? {
              unit,
              ok: true,
              detail: `${result.created ? "released" : "already released"} ${result.tag}`,
            }
          : refused(`${result.code}: ${result.message}`);
      }
    }
  };

  const released: Array<Released> = [];
  const isSkillset = (unit: string): boolean => unit.startsWith("skillsets/");
  const shared = await dependenciesFirst(
    root,
    recorded.filter((unit) => !isSkillset(unit)),
  );
  // Skillsets are compared with the shared releases they copy, so those are fetched again first.
  for (const units of [shared, recorded.filter(isSkillset)]) {
    try {
      await fetchReleases(git, remote.name);
    } catch (error) {
      return failure(
        "FETCH_FAILED",
        `could not fetch main and release tags from ${remote.name}: ${(error as Error).message}`,
      );
    }
    for (const unit of units) {
      released.push(await settle(unit));
    }
  }
  return {
    ok: true,
    mode: "release",
    checkout: root,
    plan: [],
    released,
    next: [],
  };
};

/** The units a run writes: the plan's creates and updates. */
const writtenEntries = (plan: ReadonlyArray<PlanEntry>): Array<PlanEntry & { files: UnitFiles }> =>
  plan.filter(
    (entry): entry is PlanEntry & { files: UnitFiles } =>
      entry.files !== undefined && (entry.status === "create" || entry.status === "update"),
  );

const writtenUnits = (plan: ReadonlyArray<PlanEntry>): Array<string> =>
  writtenEntries(plan).map((entry) => entry.unit);

/** Writes the plan into the checkout and commits it. Answers null when it changes nothing. */
const commitPlan = async (
  root: string,
  git: GitRunner,
  plan: ReadonlyArray<PlanEntry>,
  provenance: Provenance,
  registrar: string,
): Promise<string | null> => {
  const written = writtenEntries(plan);
  for (const entry of written) {
    const dir = path.join(root, entry.unit);
    await fs.rm(dir, { recursive: true, force: true });
    for (const [relative, bytes] of entry.files) {
      const target = path.join(dir, relative);
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.writeFile(target, bytes, { mode: isExecutable(bytes) ? 0o755 : 0o644 });
      await fs.chmod(target, isExecutable(bytes) ? 0o755 : 0o644);
    }
  }
  const units: Provenance["units"] = { ...provenance.units };
  for (const entry of plan) {
    if (entry.files === undefined) continue;
    if (entry.status === "unchanged" && provenance.units[entry.unit] !== undefined) continue;
    units[entry.unit] = {
      v1Version: entry.v1.version,
      v1Sha: entry.v1Sha ?? "",
      digest: treeDigest(entry.files),
    };
  }
  const nextProvenance: Provenance = {
    version: 1,
    units: Object.fromEntries(Object.entries(units).sort(([a], [b]) => a.localeCompare(b))),
  };
  await fs.writeFile(
    path.join(root, PROVENANCE_FILE),
    `${JSON.stringify(nextProvenance, null, 2)}\n`,
  );

  // Stage exactly what was written. `--force` because a unit may ship its own `.gitignore` (or
  // the checkout may ignore a pattern a unit uses), and an ignored file would silently go missing.
  await git([
    "add",
    "--all",
    "--force",
    "--",
    PROVENANCE_FILE,
    ...written.map((entry) => entry.unit),
  ]);
  // Record executable bits in the index even where the filesystem does not keep them.
  const executables = written.flatMap((entry) =>
    [...entry.files]
      .filter(([, bytes]) => isExecutable(bytes))
      .map(([name]) => `${entry.unit}/${name}`),
  );
  if (executables.length > 0) await git(["update-index", "--chmod=+x", "--", ...executables]);
  for (const entry of written) {
    // `-z` because Git otherwise quotes names with non-ASCII or special characters.
    const staged = (await git(["ls-files", "--stage", "-z", "--", entry.unit]))
      .split("\0")
      .filter(Boolean);
    const modes = new Map(
      staged.map((line) => [line.slice(line.indexOf("\t") + 1), line.slice(0, line.indexOf(" "))]),
    );
    const expected = [...entry.files].map(
      ([name, bytes]) =>
        [`${entry.unit}/${name}`, isExecutable(bytes) ? "100755" : "100644"] as const,
    );
    if (modes.size !== expected.length || expected.some(([name, mode]) => modes.get(name) !== mode))
      throw new Error(`staging ${entry.unit} did not record exactly the converted files`);
  }
  if ((await git(["diff", "--cached", "--name-only"])).trim() === "") return null;
  const title =
    written.length > 0
      ? `Migrate ${written.length} unit${written.length === 1 ? "" : "s"} from the v1 registry`
      : "Record v1 migration state";
  // On stdin: a large registry's notes exceed what one command-line argument can hold.
  await git(
    ["commit", "--quiet", "--file=-"],
    `${title}\n\n${markdownPlan(registrar, plan.map(summarize))}\n`,
  );
  return (await git(["rev-parse", "HEAD"])).trim();
};

export const migrateV1 = async (
  options: MigrateOptions,
  env: NodeJS.ProcessEnv,
  cwd: string,
  fetcher: Fetcher = fetch,
): Promise<MigrateResult> => {
  if ([options.dryRun, options.submit, options.release].filter(Boolean).length > 1)
    return failure(
      "CONFLICTING_MODES",
      "--dry-run, --submit and --release cannot be combined",
      true,
    );
  const branch = options.branch ?? DEFAULT_BRANCH;
  const base = options.base ?? "main";
  if (["main", "master", "HEAD", base].includes(branch))
    return failure(
      "UNSAFE_BRANCH",
      `refusing to write the migration onto ${branch}; pick another --branch`,
      true,
    );

  const location = await resolveCheckout(options, env, cwd);
  if (typeof location !== "string") return location;
  const gitEnv = isolatedGitEnv(env);
  let root: string;
  try {
    root = await checkoutRoot(location, gitEnv);
  } catch (error) {
    return failure("CHECKOUT_INVALID", (error as Error).message);
  }
  const git = gitRunner(root, gitEnv, TRANSPORTS);

  if (options.release) return releaseMigrated(root, gitEnv, git, env, fetcher);

  const credentials = await resolveV1Credentials({ registrar: options.v1Registrar }, env);
  if (credentials === null)
    return failure(
      "V1_REGISTRAR_REQUIRED",
      "Name the org's v1 registrar with --v1-registrar https://<org>.noriskillsets.dev " +
        "(or NORI_V1_REGISTRAR) and give a read token in NORI_V1_TOKEN.",
      true,
    );

  if (!options.dryRun) {
    const dirty = await git(["status", "--porcelain", "--untracked-files=normal"]);
    if (dirty.trim() !== "")
      return failure(
        "CHECKOUT_DIRTY",
        `${root} has uncommitted changes; commit or stash them first`,
      );
    const hasBranch = await git(["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]).then(
      () => true,
      () => false,
    );
    try {
      if (!hasBranch) await git(["checkout", "--quiet", "-b", branch, base]);
      else {
        // The plan must see every v2 edit the base has, or it would replace them unnoticed.
        const [ahead, behind] = (
          await git(["rev-list", "--left-right", "--count", `refs/heads/${branch}...${base}`])
        )
          .trim()
          .split(/\s+/)
          .map(Number);
        if (ahead !== 0 && behind !== 0)
          return failure(
            "BRANCH_DIVERGED",
            `${branch} and ${base} have diverged, so a plan made on ${branch} would miss what ${base} ` +
              `has gained. Merge ${base} into ${branch} and run again, or delete ${branch} (here and ` +
              `on the remote) if its changes already reached ${base}.`,
          );
        await git(["checkout", "--quiet", branch]);
        if (behind !== 0) await git(["merge", "--quiet", "--ff-only", base]);
      }
    } catch (error) {
      return failure("BRANCH_FAILED", `could not check out ${branch}: ${(error as Error).message}`);
    }
  }

  // Dry runs read the checkout as it is; writes read the branch just checked out.
  let snapshot;
  try {
    snapshot = await readV1Snapshot(credentials, fetcher);
  } catch (error) {
    const message =
      error instanceof V1ReadError || error instanceof Error ? error.message : String(error);
    return failure("V1_READ_FAILED", `could not read ${credentials.registrar}: ${message}`);
  }
  const existing = new Map<string, UnitFiles>();
  for (const top of UNIT_ROOTS) {
    const dir = path.join(root, top);
    if (!(await exists(dir))) continue;
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const files = await readFolder(path.join(dir, entry.name));
      if (files !== undefined) existing.set(`${top}/${entry.name}`, files);
    }
  }
  const provenance = await readProvenance(root);
  const plan = planMigration({
    snapshot,
    existing,
    provenance,
    tags: await knownTags(git),
    overwrite: options.overwrite ?? false,
  });
  const summary = plan.map(summarize);

  if (options.dryRun)
    return {
      ok: true,
      mode: "dry-run",
      registrar: credentials.registrar,
      checkout: root,
      plan: summary,
      next: ["Run again without --dry-run to write the plan onto a branch."],
    };

  let commit: string | null;
  try {
    commit = await commitPlan(root, git, plan, provenance, credentials.registrar);
  } catch (error) {
    // The checkout was clean before this run, so what is there now is only this run's output.
    await git(["reset", "--quiet", "--hard"]);
    await git(["clean", "--quiet", "-fdx", "--", PROVENANCE_FILE, ...writtenUnits(plan)]);
    return failure(
      "WRITE_FAILED",
      `nothing was committed on ${branch}, and the checkout was restored: ${(error as Error).message}`,
    );
  }

  let pushed: { remote: string; branch: string } | null = null;
  let pullRequest: { url: string; number: number; created: boolean } | null = null;
  const next: Array<string> = [];
  if (options.submit) {
    const remote = await checkoutRemote(root, gitEnv);
    if (remote === null) return failure("NO_REMOTE", `${root} has no remote to push ${branch} to`);
    try {
      // An explicit refspec naming only the migration branch: main is never pushed.
      await git(["push", "--quiet", remote.name, `refs/heads/${branch}:refs/heads/${branch}`]);
    } catch (error) {
      return failure(
        "PUSH_FAILED",
        `could not push ${branch} to ${remote.name}: ${(error as Error).message}`,
      );
    }
    pushed = { remote: remote.name, branch };
    // The configured spelling, before any `insteadOf` rewriting, says which forge it is.
    const configured = await git(["config", "--get", `remote.${remote.name}.url`]).catch(
      () => remote.url,
    );
    const github = githubRepository(configured.trim());
    if (github !== null) {
      const opened = await openPullRequest(
        github,
        branch,
        base,
        "Migrate skillsets from the v1 registry",
        markdownPlan(credentials.registrar, summary),
        env,
        fetcher,
      );
      if (typeof opened === "string")
        next.push(`Open a pull request from ${branch} into ${base} (${opened}).`);
      else pullRequest = opened;
    } else {
      next.push(
        `${remote.name} is not on GitHub (a local-mode registrar has no pull requests): review ${branch}, ` +
          `then merge it into ${base} and push ${base}.`,
      );
    }
  } else {
    next.push(`Review ${branch}, then push it and open a pull request (or re-run with --submit).`);
  }
  next.push(
    "After it merges: check out main, pull, and run `nori-skillsets migrate-v1 --release` " +
      "(logged in to the v2 registrar) to publish, shared units first.",
  );
  return {
    ok: true,
    mode: "write",
    registrar: credentials.registrar,
    checkout: root,
    branch,
    commit,
    plan: summary,
    pushed,
    pullRequest,
    next,
  };
};
