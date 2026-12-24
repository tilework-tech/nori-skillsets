import { loadConfig } from "../core/config.js";
import { resolveCredentials } from "../core/credentials.js";
import { registrarGitUrl } from "../core/gitCredential.js";
import { isGitUrl, repositoryLocation } from "../core/gitRemote.js";
import {
  TRANSPORTS,
  checkoutRemote,
  checkoutRoot,
  gitRunner,
  isolatedGitEnv,
  type GitRunner,
} from "../core/gitSource.js";
import { buildRelease, parseUnitPath, type BuildResult } from "../core/release.js";

export type ReleaseResult =
  | {
      ok: true;
      unit: string;
      version: string;
      tag: string;
      commit: string;
      created: boolean;
      warnings: Array<string>;
      /**
       * The remote the tag is to be pushed to, or null when the remote already has it or the
       * checkout has no remote.
       */
      remote: string | null;
    }
  | { ok: false; code: string; message: string; usage: boolean };

const failure = (code: string, message: string, usage = false): ReleaseResult => ({
  ok: false,
  code,
  message,
  usage,
});

/** The release tag folders fetched from the remote. */
const RELEASE_TAG_DIRS = ["skillsets", "skills", "agents"];

/**
 * Where `fetchReleases` keeps a remote's `main` and release tags. Dependencies resolve only to
 * releases the remote has, as a registrar reading it would.
 */
export const remoteReleaseRefs = (remote: string): { source: string; releases: string } => ({
  source: `refs/remotes/${remote}/main`,
  releases: `refs/nori/remote-tags/${remote}/`,
});

/**
 * Fetches the remote's `main` and release tags into `remoteReleaseRefs`. Only those destinations
 * are written or pruned; `--refmap=` keeps the remote's configured refspecs from writing anything
 * else.
 */
export const fetchReleases = async (git: GitRunner, remote: string): Promise<void> => {
  const { source, releases } = remoteReleaseRefs(remote);
  await git([
    "fetch",
    "--no-tags",
    "--prune",
    "--refmap=",
    "--no-write-fetch-head",
    "--",
    remote,
    `+refs/heads/main:${source}`,
    ...RELEASE_TAG_DIRS.map((dir) => `+refs/tags/${dir}/*:${releases}${dir}/*`),
  ]);
};

/**
 * A URL reduced to the endpoint it names, so spellings Git treats alike compare equal: no user
 * name or password, and no trailing `/` or `.git`.
 */
const normalized = (url: string): string => {
  if (!URL.canParse(url)) return url;
  const parsed = new URL(url);
  parsed.username = "";
  parsed.password = "";
  parsed.pathname = parsed.pathname.replace(/\/+$/, "").replace(/\.git$/, "");
  return parsed.href;
};

/** Why a build did not create a release, as a failure a terminal user can act on. */
const refusal = (
  result: Exclude<BuildResult, { kind: "released" }>,
  source: string,
  remote = "the remote",
): ReleaseResult => {
  switch (result.kind) {
    case "invalid_unit":
      return failure(
        "INVALID_UNIT",
        `${JSON.stringify(result.unit)} is not a releasable unit path; ` +
          "use skillsets/<name>, skills/<name> or agents/<name>",
        true,
      );
    case "skillset_member":
      return failure(
        "SKILLSET_MEMBER",
        `${result.unit} belongs to ${result.skillset} and is released with ${result.skillset}`,
        true,
      );
    case "source_missing":
      return failure("MAIN_MISSING", `${source} does not exist in the checkout`);
    case "unit_not_found":
      return failure("UNIT_NOT_FOUND", `${result.unit} has no nori.json on ${source}`);
    case "manifest_invalid":
      return failure(
        "MANIFEST_INVALID",
        `Invalid manifest ${result.unit}/nori.json on ${source}: ${result.messages.join("; ")}`,
      );
    case "unresolved":
      return failure(
        "UNRESOLVED",
        [
          "Dependencies have no satisfying release.",
          ...(result.unpublished.length > 0
            ? [`Release these first: ${result.unpublished.join(", ")}`]
            : []),
          ...result.messages,
        ].join("\n"),
      );
    case "version_conflict":
      return failure(
        "VERSION_CONFLICT",
        `${result.tag} already exists with other content. Bump the version.`,
      );
    case "local_tag_unpushed":
      return failure(
        "LOCAL_TAG_UNPUSHED",
        `${result.tag} is a tag in this checkout that ${remote} does not have, and it is not ` +
          `the release ${source} gives now. Delete it with \`git tag -d ${result.tag}\` and ` +
          `release again, or push it as it is with \`git push ${remote} refs/tags/${result.tag}\`.`,
      );
    case "local_tag_differs":
      return failure(
        "LOCAL_TAG_DIFFERS",
        `The tag ${result.tag} in this checkout is not ${remote}'s ${result.tag}, which is the ` +
          `release. Delete yours with \`git tag -d ${result.tag}\`.`,
      );
  }
};

/**
 * Builds a unit's release commit and annotated tag in the checkout the `repository` setting names,
 * from the remote's `main`, and pushes nothing. The remote's `main` and release tags are fetched
 * first, into `refs/remotes/<remote>/main` and `refs/nori/remote-tags/<remote>/`, so the release
 * is built from the commit a registrar would read and resolves only to releases the remote has.
 * The fetch writes no tags and no branches; the only tag written is the new release's. A checkout
 * without a remote is its own repository and releases its own `main`.
 */
export const releaseUnit = async (
  options: { unit: string },
  env: NodeJS.ProcessEnv = process.env,
): Promise<ReleaseResult> => {
  const unit = parseUnitPath(options.unit);
  if (unit === null) return refusal({ kind: "invalid_unit", unit: options.unit }, "main");
  if (unit.parent !== null)
    return refusal({ kind: "skillset_member", unit: unit.path, skillset: unit.parent }, "main");

  const config = await loadConfig(env);
  if (!config.ok) return failure(config.code, config.message);
  const repository = config.config.repository?.[0];
  if (repository === undefined)
    return failure(
      "REPOSITORY_NOT_SELECTED",
      "Select the checkout to release from with `config set repository --value <checkout>`.",
    );
  if (isGitUrl(repository))
    return failure(
      "REPOSITORY_NOT_CHECKOUT",
      `release builds in a checkout, but repository is the Git URL ${repository}. ` +
        "Clone it and set repository to the checkout path.",
    );

  try {
    const gitEnv = isolatedGitEnv(env);
    const root = await checkoutRoot(repositoryLocation(repository), gitEnv);
    const git = gitRunner(root, gitEnv, TRANSPORTS);
    const remote = await checkoutRemote(root, gitEnv);
    let source = "refs/heads/main";
    let releases = "refs/tags/";
    if (remote !== null) {
      const credentials = await resolveCredentials(env);
      if (
        credentials.registrar !== undefined &&
        normalized(registrarGitUrl(credentials.registrar)) === normalized(remote.url)
      )
        return failure(
          "REGISTRAR_REMOTE",
          `${remote.name} is the registrar's repository, which creates its own releases. ` +
            "Publish through the registrar instead.",
        );
      ({ source, releases } = remoteReleaseRefs(remote.name));
      const fetched = await fetchReleases(git, remote.name).then(
        () => null,
        (error: unknown) => (error instanceof Error ? error.message : String(error)),
      );
      if (fetched !== null)
        return failure(
          "FETCH_FAILED",
          `Could not fetch main and release tags from ${remote.name}:\n${fetched}`,
        );
    }

    const ident = await git(["var", "GIT_AUTHOR_IDENT"]);
    const [, name = "", email = ""] = /^(.*) <(.*)> \d+ [+-]\d{4}$/.exec(ident.trim()) ?? [];
    const result = await buildRelease({
      repository: { root, env: gitEnv },
      source,
      releases,
      unit: unit.path,
      actor: { login: name, name, email },
    });
    const label = remote === null ? "main" : `${remote.name}/main`;
    if (result.kind === "unresolved" && remote !== null) {
      // A release tag only this checkout has does not count until it is pushed.
      const unpushed = (
        await Promise.all(
          result.unpublished.map((unitPath) =>
            git(["for-each-ref", "--format=%(refname)", `refs/tags/${unitPath}@*`]),
          ),
        )
      )
        .flatMap((listed) => listed.split("\n"))
        .filter(Boolean);
      if (unpushed.length > 0)
        result.messages.push(
          "These releases exist only in this checkout. Push them first:",
          ...unpushed.map((ref) => `  git push ${remote.name} ${ref}`),
        );
    }
    if (result.kind !== "released") return refusal(result, label, remote?.name);
    return {
      ok: true,
      unit: result.unit,
      version: result.version,
      tag: result.tag,
      commit: result.commit,
      created: result.created,
      warnings: result.warnings,
      remote: result.published ? null : (remote?.name ?? null),
    };
  } catch (error) {
    return failure("RELEASE_FAILED", error instanceof Error ? error.message : String(error));
  }
};
