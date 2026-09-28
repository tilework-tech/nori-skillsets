import { execFile, execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { saveCredentials } from "../core/credentials.js";
import { registrarGitUrl } from "../core/gitCredential.js";
import { configPath } from "../core/paths.js";
import { makeGitRepository, writeGitUnit, type GitRepository } from "../testing/gitRepository.js";
import { runCli } from "../testing/runCli.js";
import { makeTmpHome, type TmpHome } from "../testing/tmpHome.js";

const exec = promisify(execFile);

let checkout: GitRepository;
let home: TmpHome;
let remote: string;
let env: NodeJS.ProcessEnv;
const cleanups: Array<() => Promise<void>> = [];

const useRepository = (value: string): Promise<void> =>
  fs.writeFile(configPath(home.env), JSON.stringify({ repository: [value] }));

beforeEach(async () => {
  checkout = await makeGitRepository();
  home = await makeTmpHome();
  remote = await fs.mkdtemp(path.join(os.tmpdir(), "nori-release-remote-"));
  cleanups.push(checkout.cleanup, home.cleanup, () =>
    fs.rm(remote, { recursive: true, force: true }),
  );
  env = { ...checkout.env, ...home.env };
  await exec("git", ["init", "--quiet", "--bare", "--initial-branch=main", remote], { env });
  await checkout.git("remote", "add", "origin", remote);
  await useRepository(checkout.root);
});
afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((cleanup) => cleanup()));
});

const release = (unit: string, extra: string[] = []) => runCli(["release", unit, ...extra], env);
const released = async (unit: string) => {
  const result = await release(unit, ["--json"]);
  expect(result.exitCode, result.stdout + result.stderr).toBe(0);
  return JSON.parse(result.stdout).data as {
    unit: string;
    version: string;
    tag: string;
    commit: string;
    created: boolean;
    warnings: string[];
  };
};
const refused = async (unit: string) => {
  const result = await release(unit, ["--json"]);
  expect(result.exitCode, result.stdout + result.stderr).toBe(1);
  return JSON.parse(result.stdout).error as { code: string; message: string };
};
const push = (...refs: string[]) => checkout.git("push", "--quiet", "origin", ...refs);
const remoteGit = async (...args: string[]): Promise<string> =>
  (await exec("git", ["--git-dir", remote, ...args], { env })).stdout.trim();
const remoteMain = () => remoteGit("rev-parse", "refs/heads/main");
const files = async (ref: string) =>
  (await checkout.git("ls-tree", "-r", "--name-only", ref)).split("\n");
const show = (ref: string, file: string) => checkout.git("show", `${ref}:${file}`);
const localTags = async () => (await checkout.git("tag", "--list")).split("\n").filter(Boolean);

/** Commits the working tree on `main` and pushes it, as an author whose change was merged. */
const merge = async () => {
  await checkout.commit();
  await push("main");
};

describe("release", () => {
  test("tags a shared skill in the checkout on the remote's main and pushes nothing", async () => {
    await writeGitUnit(checkout, "skills/x", "1.0.0");
    await merge();

    const result = await release("skills/x");

    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stdout).toContain(
      "Created skills/x@1.0.0. Push it with: git push origin refs/tags/skills/x@1.0.0",
    );
    expect(await checkout.git("cat-file", "-t", "refs/tags/skills/x@1.0.0")).toBe("tag");
    const [, ...parents] = (
      await checkout.git("rev-list", "--parents", "-n", "1", "skills/x@1.0.0^{commit}")
    ).split(" ");
    expect(parents).toEqual([await remoteMain()]);
    expect(await files("skills/x@1.0.0")).toEqual(["skills/x/SKILL.md", "skills/x/nori.json"]);
    expect(await checkout.git("log", "-1", "--format=%B", "skills/x@1.0.0^{commit}")).toBe(
      "Release skills/x 1.0.0\n\nNori-Author: Nori Test",
    );
    expect(await remoteGit("tag", "--list")).toBe("");
  });

  test("never releases commits on the checkout's main that the remote does not have", async () => {
    await writeGitUnit(checkout, "skills/x", "1.0.0", { contents: "reviewed\n" });
    await merge();
    const reviewed = await remoteMain();
    await writeGitUnit(checkout, "skills/x", "2.0.0", { contents: "unpushed\n" });
    await checkout.commit();

    const data = await released("skills/x");

    expect(data.tag).toBe("skills/x@1.0.0");
    expect(await checkout.git("rev-parse", "skills/x@1.0.0^{commit}^")).toBe(reviewed);
    expect(await show("skills/x@1.0.0", "skills/x/SKILL.md")).toBe("reviewed");
    expect(await localTags()).toEqual(["skills/x@1.0.0"]);
  });

  test("releases the remote's latest main, not a stale local view of it", async () => {
    await writeGitUnit(checkout, "skills/x", "1.0.0", { contents: "first\n" });
    await merge();
    const stale = await checkout.git("rev-parse", "HEAD");
    await writeGitUnit(checkout, "skills/x", "1.1.0", { contents: "merged elsewhere\n" });
    await merge();
    await checkout.git("reset", "--quiet", "--hard", stale);
    await checkout.git("update-ref", "refs/remotes/origin/main", stale);
    const branches = await checkout.git("for-each-ref", "refs/heads");
    const head = await checkout.git("symbolic-ref", "HEAD");

    const data = await released("skills/x");

    expect(data.tag).toBe("skills/x@1.1.0");
    expect(await show("skills/x@1.1.0", "skills/x/SKILL.md")).toBe("merged elsewhere");
    expect(await checkout.git("for-each-ref", "refs/heads")).toBe(branches);
    expect(await checkout.git("symbolic-ref", "HEAD")).toBe(head);
    expect(await checkout.git("rev-parse", "main")).toBe(stale);
  });

  test("keeps unpushed release tags when Git is configured to prune on fetch", async () => {
    await checkout.git("config", "fetch.prune", "true");
    await checkout.git("config", "fetch.pruneTags", "true");
    await writeGitUnit(checkout, "skills/x", "1.0.0");
    await writeGitUnit(checkout, "skills/y", "1.0.0");
    await merge();
    await released("skills/x");

    await released("skills/y");

    expect(await localTags()).toEqual(["skills/x@1.0.0", "skills/y@1.0.0"]);
  });

  test("stops counting a dependency release once the remote deletes its tag", async () => {
    await writeGitUnit(checkout, "skills/base", "1.0.0");
    await writeGitUnit(checkout, "skills/other", "1.0.0");
    await writeGitUnit(checkout, "skillsets/team", "1.0.0", {
      dependencies: { skills: { base: "1.0.0" } },
    });
    await merge();
    await push(`refs/tags/${(await released("skills/base")).tag}`);
    await checkout.git("tag", "-d", "skills/base@1.0.0");
    await released("skills/other");
    await remoteGit("tag", "-d", "skills/base@1.0.0");

    const error = await refused("skillsets/team");

    expect(error.code).toBe("UNRESOLVED");
    expect(error.message).toContain("Release these first: skills/base");
  });

  test("ignores the checked-out branch and uncommitted work", async () => {
    await writeGitUnit(checkout, "skills/x", "1.0.0", { contents: "reviewed\n" });
    await merge();
    await checkout.git("switch", "--quiet", "-c", "feature");
    await writeGitUnit(checkout, "skills/x", "1.0.0", { contents: "on a branch\n" });
    await checkout.commit();
    await checkout.write("skills/x/SKILL.md", "uncommitted\n");
    await checkout.write("skills/x/extra.md", "untracked\n");

    await released("skills/x");

    expect(await files("skills/x@1.0.0")).toEqual(["skills/x/SKILL.md", "skills/x/nori.json"]);
    expect(await show("skills/x@1.0.0", "skills/x/SKILL.md")).toBe("reviewed");
  });

  test("releases a checkout without a remote from its own main", async () => {
    await checkout.git("remote", "remove", "origin");
    await writeGitUnit(checkout, "skills/x", "1.0.0", { contents: "local\n" });
    const main = await checkout.commit();
    await checkout.git("switch", "--quiet", "-c", "feature");
    await writeGitUnit(checkout, "skills/x", "1.0.0", { contents: "on a branch\n" });
    await checkout.commit();

    const result = await release("skills/x");

    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stdout.trim()).toBe("Created skills/x@1.0.0.");
    expect(await checkout.git("rev-parse", "skills/x@1.0.0^{commit}^")).toBe(main);
    expect(await show("skills/x@1.0.0", "skills/x/SKILL.md")).toBe("local");
  });

  test("treats a checkout's own tags as the releases when it has no remote", async () => {
    await checkout.git("remote", "remove", "origin");
    await writeGitUnit(checkout, "skills/x", "1.0.0", { contents: "first\n" });
    await checkout.commit();
    await released("skills/x");

    const again = await release("skills/x");

    expect(again.stdout.trim()).toBe("skills/x@1.0.0 already exists with this content.");

    await writeGitUnit(checkout, "skills/x", "1.0.0", { contents: "changed\n" });
    await checkout.commit();

    const error = await refused("skills/x");

    expect(error.code).toBe("VERSION_CONFLICT");
    expect(error.message).toContain("Bump the version");
  });

  test("releases a skillset in a SHA-256 repository", async () => {
    const repo = await makeGitRepository("sha256");
    cleanups.push(repo.cleanup);
    env = { ...repo.env, ...home.env };
    await useRepository(repo.root);
    await writeGitUnit(repo, "skills/base", "1.0.0");
    await writeGitUnit(repo, "skillsets/team", "1.0.0", {
      dependencies: { skills: { base: "1.0.0" } },
    });
    await repo.commit();

    await released("skills/base");
    await released("skillsets/team");

    expect(
      (await repo.git("ls-tree", "-r", "--name-only", "skillsets/team@1.0.0")).split("\n"),
    ).toEqual([
      "skillsets/team/AGENTS.md",
      "skillsets/team/nori.json",
      "skillsets/team/skills/base/SKILL.md",
      "skillsets/team/skills/base/nori.json",
    ]);
  });

  test("refuses a checkout whose remote is the logged-in registrar", async () => {
    const registrar = "http://127.0.0.1:9";
    await saveCredentials({ registrar, token: `nori_testorg_${"a".repeat(64)}` }, env);
    await checkout.git("remote", "set-url", "origin", registrarGitUrl(registrar));
    await writeGitUnit(checkout, "skills/x", "1.0.0");
    await checkout.commit();

    const error = await refused("skills/x");

    expect(error.code).toBe("REGISTRAR_REMOTE");
    expect(error.message).toMatch(/publish .*through the registrar/i);
    expect(await localTags()).toEqual([]);
  });

  test.each([
    ["without .git", "http://127.0.0.1:9/git/repository"],
    ["with a trailing slash", "http://127.0.0.1:9/git/repository.git/"],
    ["with a user name", "http://someone@127.0.0.1:9/git/repository.git"],
  ])("refuses a remote that names the logged-in registrar's repository %s", async (_, url) => {
    await saveCredentials(
      { registrar: "http://127.0.0.1:9", token: `nori_testorg_${"a".repeat(64)}` },
      env,
    );
    await checkout.git("remote", "set-url", "origin", url);
    await writeGitUnit(checkout, "skills/x", "1.0.0");
    await checkout.commit();

    expect((await refused("skills/x")).code).toBe("REGISTRAR_REMOTE");
  });

  test("refuses a repository setting that is a Git URL", async () => {
    await useRepository("https://example.invalid/skillsets.git");

    const error = await refused("skills/x");

    expect(error.code).toBe("REPOSITORY_NOT_CHECKOUT");
    expect(error.message).toContain("https://example.invalid/skillsets.git");
  });

  test("refuses when no repository is selected", async () => {
    await fs.rm(configPath(home.env));

    const error = await refused("skills/x");

    expect(error.code).toBe("REPOSITORY_NOT_SELECTED");
    expect(error.message).toContain("config set repository");
  });

  test("refuses a skill that belongs to a skillset as bad usage", async () => {
    await writeGitUnit(checkout, "skillsets/team", "1.0.0");
    await checkout.write("skillsets/team/skills/own/SKILL.md", "own\n");
    await checkout.write(
      "skillsets/team/skills/own/nori.json",
      '{"name":"own","version":"1.0.0","type":"skill"}\n',
    );
    await merge();

    const result = await release("skillsets/team/skills/own", ["--json"]);

    expect(result.exitCode).toBe(2);
    expect(JSON.parse(result.stdout).error.message).toContain("released with skillsets/team");
    expect(await localTags()).toEqual([]);
  });

  test.each(["widgets/x", "skills", "skills/x/y"])("refuses %s as bad usage", async (unit) => {
    const result = await release(unit, ["--json"]);

    expect(result.exitCode).toBe(2);
    expect(JSON.parse(result.stdout).error.code).toBe("INVALID_UNIT");
  });

  test("refuses a unit that is not on the remote's main", async () => {
    await writeGitUnit(checkout, "skills/other", "1.0.0");
    await merge();
    await writeGitUnit(checkout, "skills/x", "1.0.0");
    await checkout.commit();

    const error = await refused("skills/x");

    expect(error.code).toBe("UNIT_NOT_FOUND");
    expect(error.message).toContain("skills/x");
    expect(await localTags()).toEqual([]);
  });

  test("refuses when the remote cannot be fetched rather than releasing local main", async () => {
    await writeGitUnit(checkout, "skills/x", "1.0.0");
    await merge();
    await fs.rm(remote, { recursive: true, force: true });

    const error = await refused("skills/x");

    expect(error.code).toBe("FETCH_FAILED");
    expect(await localTags()).toEqual([]);
  });

  test("refuses a manifest that does not describe its folder", async () => {
    await checkout.write("skills/x/nori.json", '{"name":"y","version":"1.0.0","type":"skill"}\n');
    await checkout.write("skills/x/SKILL.md", "# x\n");
    await merge();

    const error = await refused("skills/x");

    expect(error.code).toBe("MANIFEST_INVALID");
    expect(error.message).toContain("skills/x/nori.json");
    expect(await localTags()).toEqual([]);
  });

  test("refuses a dependency without any release and names it", async () => {
    await writeGitUnit(checkout, "skills/base", "1.0.0");
    await writeGitUnit(checkout, "skills/mid", "1.0.0", {
      dependencies: { skills: { base: "1.0.0" } },
    });
    await writeGitUnit(checkout, "skillsets/team", "1.0.0", {
      dependencies: { skills: { mid: "1.0.0" } },
    });
    await merge();

    const error = await refused("skillsets/team");

    expect(error.code).toBe("UNRESOLVED");
    expect(error.message).toContain("Release these first: skills/base, skills/mid");
    expect(await localTags()).toEqual([]);
  });

  test("does not count a dependency release that was never pushed", async () => {
    await writeGitUnit(checkout, "skills/base", "1.0.0");
    await writeGitUnit(checkout, "skillsets/team", "1.0.0", {
      dependencies: { skills: { base: "1.0.0" } },
    });
    await merge();
    await released("skills/base");

    const error = await refused("skillsets/team");

    expect(error.code).toBe("UNRESOLVED");
    expect(error.message).toContain("Release these first: skills/base");
    expect(error.message).toContain("git push origin refs/tags/skills/base@1.0.0");
    expect(await localTags()).toEqual(["skills/base@1.0.0"]);
  });

  test("refuses a dependency whose releases are all below its floor", async () => {
    await writeGitUnit(checkout, "skills/base", "1.0.0");
    await merge();
    await released("skills/base");
    await push("refs/tags/skills/base@1.0.0");
    await writeGitUnit(checkout, "skillsets/team", "1.0.0", {
      dependencies: { skills: { base: "2.0.0" } },
    });
    await merge();

    const error = await refused("skillsets/team");

    expect(error.code).toBe("UNRESOLVED");
    expect(error.message).toContain("skills/base is published no higher than 1.0.0");
    expect(await localTags()).toEqual(["skills/base@1.0.0"]);
  });

  test("answers a release the remote already has as done and refuses changed content", async () => {
    await writeGitUnit(checkout, "skills/x", "1.0.0", { contents: "first\n" });
    await merge();
    const first = await released("skills/x");
    await push("refs/tags/skills/x@1.0.0");
    const tagObject = await remoteGit("rev-parse", "refs/tags/skills/x@1.0.0");
    await checkout.git("tag", "-d", "skills/x@1.0.0");

    const again = await release("skills/x");

    expect(again.exitCode, again.stderr).toBe(0);
    expect(again.stdout.trim()).toBe("skills/x@1.0.0 already exists with this content.");
    expect((await released("skills/x")).created).toBe(false);
    expect(first.created).toBe(true);
    expect(await localTags()).toEqual([]);

    await writeGitUnit(checkout, "skills/x", "1.0.0", { contents: "changed\n" });
    await merge();

    const error = await refused("skills/x");

    expect(error.code).toBe("VERSION_CONFLICT");
    expect(error.message).toContain("skills/x@1.0.0");
    expect(error.message).toContain("Bump the version");
    expect(await remoteGit("rev-parse", "refs/tags/skills/x@1.0.0")).toBe(tagObject);
    expect(await localTags()).toEqual([]);
  });

  test("answers a repeated release that was never pushed with the push command", async () => {
    await writeGitUnit(checkout, "skills/x", "1.0.0");
    await merge();
    await released("skills/x");
    const tagObject = await checkout.git("rev-parse", "refs/tags/skills/x@1.0.0");

    const again = await release("skills/x");

    expect(again.exitCode, again.stderr).toBe(0);
    expect(again.stdout.trim()).toBe(
      "skills/x@1.0.0 already exists in this checkout. " +
        "Push it with: git push origin refs/tags/skills/x@1.0.0",
    );
    expect(await checkout.git("rev-parse", "refs/tags/skills/x@1.0.0")).toBe(tagObject);
  });

  test("tells a stale unpushed release tag apart from a version conflict", async () => {
    await writeGitUnit(checkout, "skills/x", "1.0.0", { contents: "first\n" });
    await merge();
    await released("skills/x");
    const tagObject = await checkout.git("rev-parse", "refs/tags/skills/x@1.0.0");
    await writeGitUnit(checkout, "skills/x", "1.0.0", { contents: "changed\n" });
    await merge();

    const error = await refused("skills/x");

    expect(error.code).toBe("LOCAL_TAG_UNPUSHED");
    expect(error.message).not.toContain("Bump the version");
    expect(error.message).toContain("git tag -d skills/x@1.0.0");
    expect(error.message).toContain("git push origin refs/tags/skills/x@1.0.0");
    expect(await checkout.git("rev-parse", "refs/tags/skills/x@1.0.0")).toBe(tagObject);
  });

  test("reports a local release tag that differs from the remote's", async () => {
    await writeGitUnit(checkout, "skills/x", "1.0.0");
    await merge();
    await released("skills/x");
    await push("refs/tags/skills/x@1.0.0");
    await checkout.git("tag", "-d", "skills/x@1.0.0");
    await checkout.git("tag", "skills/x@1.0.0", "main");

    const error = await refused("skills/x");

    expect(error.code).toBe("LOCAL_TAG_DIFFERS");
    expect(error.message).toContain("origin");
    expect(error.message).toContain("git tag -d skills/x@1.0.0");
    expect(await checkout.git("cat-file", "-t", "refs/tags/skills/x@1.0.0")).toBe("commit");
  });

  test("copies a skillset's dependencies from their releases, and its own unit wins", async () => {
    await writeGitUnit(checkout, "skills/base", "1.0.0", { contents: "released base\n" });
    await writeGitUnit(checkout, "skills/clash", "1.0.0", { contents: "shared clash\n" });
    await writeGitUnit(checkout, "agents/helper", "1.0.0", {
      dependencies: { skills: { base: "1.0.0" } },
    });
    await writeGitUnit(checkout, "skillsets/team", "1.0.0", {
      dependencies: { skills: { clash: "1.0.0" }, agents: { helper: "1.0.0" } },
    });
    await checkout.write("skillsets/team/skills/clash/SKILL.md", "own clash\n");
    await merge();
    for (const unit of ["skills/base", "skills/clash", "agents/helper"]) {
      const { tag } = await released(unit);
      await push(`refs/tags/${tag}`);
      await checkout.git("tag", "-d", tag);
    }
    await checkout.write("skills/base/SKILL.md", "unreleased base\n");
    await merge();

    const data = await released("skillsets/team");

    expect(await files("skillsets/team@1.0.0")).toEqual([
      "skillsets/team/AGENTS.md",
      "skillsets/team/agents/helper/SUBAGENT.md",
      "skillsets/team/agents/helper/nori.json",
      "skillsets/team/nori.json",
      "skillsets/team/skills/base/SKILL.md",
      "skillsets/team/skills/base/nori.json",
      "skillsets/team/skills/clash/SKILL.md",
    ]);
    expect(await show("skillsets/team@1.0.0", "skillsets/team/skills/base/SKILL.md")).toBe(
      "released base",
    );
    expect(await show("skillsets/team@1.0.0", "skillsets/team/skills/clash/SKILL.md")).toBe(
      "own clash",
    );
    expect(data.warnings).toEqual([
      "skillsets/team/skills/clash is released in place of skills/clash, which has the same name.",
    ]);
    expect((await remoteGit("tag", "--list")).split("\n")).toEqual([
      "agents/helper@1.0.0",
      "skills/base@1.0.0",
      "skills/clash@1.0.0",
    ]);
  });

  test("copies the dependencies of a shared unit that the skillset's own unit replaces", async () => {
    await writeGitUnit(checkout, "skills/base", "1.0.0");
    await writeGitUnit(checkout, "skills/clash", "1.0.0", {
      dependencies: { skills: { base: "1.0.0" } },
    });
    await writeGitUnit(checkout, "skillsets/team", "1.0.0", {
      dependencies: { skills: { clash: "1.0.0" } },
    });
    await checkout.write("skillsets/team/skills/clash/SKILL.md", "own clash\n");
    await merge();
    for (const unit of ["skills/base", "skills/clash"])
      await push(`refs/tags/${(await released(unit)).tag}`);

    await released("skillsets/team");

    expect(await files("skillsets/team@1.0.0")).toEqual([
      "skillsets/team/AGENTS.md",
      "skillsets/team/nori.json",
      "skillsets/team/skills/base/SKILL.md",
      "skillsets/team/skills/base/nori.json",
      "skillsets/team/skills/clash/SKILL.md",
    ]);
  });

  test("copies the highest release of a dependency", async () => {
    await writeGitUnit(checkout, "skills/base", "1.0.0", { contents: "one\n" });
    await merge();
    await push(`refs/tags/${(await released("skills/base")).tag}`);
    await writeGitUnit(checkout, "skills/base", "1.2.0", { contents: "one point two\n" });
    await merge();
    await push(`refs/tags/${(await released("skills/base")).tag}`);
    await writeGitUnit(checkout, "skills/base", "2.0.0-rc.1", { contents: "prerelease\n" });
    await merge();
    await push(`refs/tags/${(await released("skills/base")).tag}`);
    await writeGitUnit(checkout, "skillsets/team", "1.0.0", {
      dependencies: { skills: { base: "1.0.0" } },
    });
    await merge();

    await released("skillsets/team");

    expect(await show("skillsets/team@1.0.0", "skillsets/team/skills/base/SKILL.md")).toBe(
      "one point two",
    );
  });

  test("reports shadowed dependencies as notes beside the created tag", async () => {
    await writeGitUnit(checkout, "skills/clash", "1.0.0");
    await writeGitUnit(checkout, "skillsets/team", "1.0.0", {
      dependencies: { skills: { clash: "1.0.0" } },
    });
    await checkout.write("skillsets/team/skills/clash/SKILL.md", "own clash\n");
    await merge();
    await push(`refs/tags/${(await released("skills/clash")).tag}`);

    const result = await release("skillsets/team");

    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stderr).toContain(
      "skillsets/team/skills/clash is released in place of skills/clash, which has the same name.",
    );
    expect(result.stdout).toContain("Created skillsets/team@1.0.0.");
  });

  test("refuses a unit holding a symlink, which layer cannot read", async () => {
    await writeGitUnit(checkout, "skills/x", "1.0.0");
    await fs.symlink("SKILL.md", path.join(checkout.root, "skills/x/LINK.md"));
    await merge();

    const error = await refused("skills/x");

    expect(error.code).toBe("RELEASE_INVALID");
    expect(error.message).toContain("skills/x/LINK.md");
    expect(await localTags()).toEqual([]);
  });

  test("refuses a skillset whose own member carries a manifest for another unit", async () => {
    await writeGitUnit(checkout, "skillsets/team", "1.0.0");
    await checkout.write("skillsets/team/skills/own/SKILL.md", "own\n");
    await checkout.write(
      "skillsets/team/skills/own/nori.json",
      '{"name":"other","version":"1.0.0","type":"skill"}\n',
    );
    await merge();

    const error = await refused("skillsets/team");

    expect(error.code).toBe("RELEASE_INVALID");
    expect(error.message).toContain("skills/own");
    expect(await localTags()).toEqual([]);
  });
});

/**
 * The registrar's publish tests build this same fixture and expect the same tree hash, so the two
 * copies of the build code are held to one answer. Every file ends with a newline.
 */
const writeConformanceFixture = async (repo: GitRepository): Promise<void> => {
  const files: Record<string, string> = {
    "skills/base/nori.json": '{"name":"base","version":"1.0.0","type":"skill"}',
    "skills/base/SKILL.md": "# base",
    "skills/base/scripts/run.sh": "#!/bin/sh",
    "skills/clash/nori.json": '{"name":"clash","version":"1.0.0","type":"skill"}',
    "skills/clash/SKILL.md": "# shared clash",
    "agents/helper/nori.json":
      '{"name":"helper","version":"2.0.0","type":"subagent","dependencies":{"skills":{"base":"1.0.0"}}}',
    "agents/helper/SUBAGENT.md": "# helper",
    "skillsets/team/nori.json":
      '{"name":"team","version":"1.0.0","type":"skillset","dependencies":{"skills":{"clash":"1.0.0"},"agents":{"helper":"2.0.0"}}}',
    "skillsets/team/AGENTS.md": "# team",
    "skillsets/team/skills/clash/SKILL.md": "# own clash",
  };
  for (const [file, contents] of Object.entries(files)) await repo.write(file, `${contents}\n`);
  await fs.chmod(path.join(repo.root, "skills/base/scripts/run.sh"), 0o755);
};
/**
 * After the fixture is merged, each stage merges its changes and then releases and pushes its
 * units, in order. `skillsets/team` is released last.
 */
const CONFORMANCE_STAGES: Array<{ changes: Record<string, string>; releases: Array<string> }> = [
  { changes: {}, releases: ["skills/base", "skills/clash", "agents/helper"] },
  {
    changes: {
      "agents/helper/nori.json":
        '{"name":"helper","version":"2.1.0-rc.1","type":"subagent","dependencies":{"skills":{"base":"1.0.0"}}}',
      "agents/helper/SUBAGENT.md": "# helper rc",
    },
    releases: ["agents/helper"],
  },
  { changes: { "skills/base/SKILL.md": "# base changed" }, releases: [] },
];
/** Builds the fixture and runs every stage, handing each release to `publish`. */
const runConformanceStages = async (publish: (unit: string) => Promise<void>): Promise<void> => {
  await writeConformanceFixture(checkout);
  await merge();
  for (const stage of CONFORMANCE_STAGES) {
    const changes = Object.entries(stage.changes);
    for (const [file, contents] of changes) await checkout.write(file, `${contents}\n`);
    if (changes.length > 0) await merge();
    for (const unit of stage.releases) await publish(unit);
  }
};
/** The tree the registrar's conformance test expects for `skillsets/team@1.0.0` (SHA-1). */
const CONFORMANCE_TREE = "bbaf5979287ec4532bbba6b53b915572971892cc";

describe("release conformance", () => {
  test("builds the tree the registrar builds for the shared fixture", async () => {
    await runConformanceStages(async (unit) => {
      await push(`refs/tags/${(await released(unit)).tag}`);
    });

    const data = await released("skillsets/team");

    expect(await checkout.git("rev-parse", "skillsets/team@1.0.0^{tree}")).toBe(CONFORMANCE_TREE);
    expect(data.warnings).toEqual([
      "skillsets/team/skills/clash is released in place of skills/clash, which has the same name.",
    ]);
  });

  /**
   * Builds the same input with this client and with the registrar's own build, each in its own
   * clone of one remote. Runs only against a built registrar checkout:
   *
   *   NORI_REGISTRAR_DIR=/path/to/nori-registrar-v2 npx vitest run src/commands/release.test.ts
   *
   * (`npm run build` in the registrar first, so `build/server` exists.)
   */
  test.skipIf(!process.env.NORI_REGISTRAR_DIR)(
    "builds the same trees as the registrar's publish",
    async () => {
      const build = path.join(process.env.NORI_REGISTRAR_DIR as string, "build", "server");
      const { publishUnit } = await import(path.join(build, "features/publish/publish.js"));
      const { gitObjects } = await import(path.join(build, "providers/forge/git-objects.js"));
      const { forgeCatalog } = await import(path.join(build, "providers/forge/catalog.js"));

      const other = await fs.mkdtemp(path.join(os.tmpdir(), "nori-release-registrar-"));
      cleanups.push(() => fs.rm(other, { recursive: true, force: true }));
      await exec("git", ["clone", "--quiet", remote, other], { env });
      const otherGit = (...args: string[]): string =>
        execFileSync("git", ["-C", other, ...args], { env, encoding: "utf8" }).trim();
      const objects = gitObjects((args: string[], input?: string, extra?: NodeJS.ProcessEnv) =>
        execFileSync("git", ["-C", other, ...args], {
          input,
          encoding: "utf8",
          env: { ...env, ...extra },
          stdio: ["pipe", "pipe", "pipe"],
        }),
      );
      const actor = { login: "Nori Test", name: "Nori Test", email: "t@example.invalid" };
      const registrarRelease = async (unit: string): Promise<string> => {
        otherGit(
          "fetch",
          "--quiet",
          "origin",
          "+refs/heads/main:refs/remotes/origin/main",
          "refs/tags/*:refs/tags/*",
        );
        const result = await publishUnit({
          forge: { ...objects, actor: async () => ({ ...actor, canPush: true }) },
          catalog: forgeCatalog(objects),
          branch: "refs/remotes/origin/main",
          unit,
          token: "",
          actor: { ...actor, canPush: true },
        });
        expect(result.kind).toBe("published");
        return otherGit("rev-parse", `${result.tag}^{tree}`);
      };

      await runConformanceStages(async (unit) => {
        const { tag } = await released(unit);
        expect(await registrarRelease(unit)).toBe(await checkout.git("rev-parse", `${tag}^{tree}`));
        otherGit("tag", "-d", tag);
        await push(`refs/tags/${tag}`);
      });

      await released("skillsets/team");

      expect(await registrarRelease("skillsets/team")).toBe(
        await checkout.git("rev-parse", "skillsets/team@1.0.0^{tree}"),
      );
    },
  );
});
