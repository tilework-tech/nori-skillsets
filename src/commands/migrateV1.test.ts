import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import type { V1Package, V1Snapshot } from "../core/migrateV1.js";
import type { MigrateResult } from "./migrateV1.js";
import { makeGitRepository, type GitRepository } from "../testing/gitRepository.js";
import { runCli } from "../testing/runCli.js";
import { makeTarGz } from "../testing/tarball.js";
import { makeTmpHome, type TmpHome } from "../testing/tmpHome.js";
import { demoLikeSnapshot, v1Package, v1Skill, v1SkillsetManifest } from "../testing/v1Fixtures.js";

const exec = promisify(execFile);

type Served = {
  missingTarballs?: Array<string>;
  snapshot: V1Snapshot;
  requests: Array<{ method: string; url: string; auth?: string }>;
};

/** A v1 registrar serving the listing, packument and tarball routes `sks download` uses. */
const startV1Registrar = async (
  served: Served,
): Promise<{ url: string; close: () => Promise<void> }> => {
  const segment = { skillsets: "skillset", skills: "skill", subagents: "subagent" } as const;
  const server = http.createServer((req, res) => {
    served.requests.push({
      method: req.method ?? "",
      url: req.url ?? "",
      auth: req.headers.authorization,
    });
    if (req.headers.authorization !== "Bearer nori_acme_test") {
      res.writeHead(401, { "content-type": "application/json" }).end('{"error":"Unauthorized"}');
      return;
    }
    const url = new URL(req.url ?? "/", "http://x");
    const [, api, kind, name, extra, file] = url.pathname.split("/");
    if (api !== "api" || !(kind! in segment)) {
      res.writeHead(404).end();
      return;
    }
    const packages: Array<V1Package> = served.snapshot[kind as keyof typeof segment] ?? [];
    if (name === "all") {
      const offset = Number(url.searchParams.get("offset") ?? 0);
      const limit = Number(url.searchParams.get("limit") ?? 100);
      const rows = packages
        .slice(offset, offset + limit)
        .map((pkg) => ({ name: pkg.name, version: pkg.version, vouchStatus: "org_created" }));
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(rows));
      return;
    }
    const pkg = packages.find((candidate) => candidate.name === decodeURIComponent(name ?? ""));
    if (pkg === undefined) {
      res.writeHead(404).end('{"error":"not found"}');
      return;
    }
    if (extra === undefined) {
      res.writeHead(200, { "content-type": "application/json" }).end(
        JSON.stringify({
          name: pkg.name,
          "dist-tags": { latest: pkg.version },
          versions: { [pkg.version]: { tarballSha: pkg.sha, dist: { shasum: pkg.sha } } },
        }),
      );
      return;
    }
    if (extra === "tarball" && served.missingTarballs?.includes(pkg.name)) {
      res
        .writeHead(404, { "content-type": "application/json" })
        .end('{"error":"Tarball file not found"}');
      return;
    }
    if (extra === "tarball" && file === `${pkg.name}-${pkg.version}.tgz`) {
      res.writeHead(200, { "content-type": "application/gzip" }).end(
        makeTarGz(
          [...pkg.files].map(([entry, contents]) => ({
            path: entry,
            contents,
            mode: entry.endsWith(".sh") ? 0o755 : 0o644,
          })),
        ),
      );
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
};

let checkout: GitRepository;
let home: TmpHome;
let remote: string;
let env: NodeJS.ProcessEnv;
let served: Served;
let registrar: { url: string; close: () => Promise<void> };
const cleanups: Array<() => Promise<void>> = [];

beforeEach(async () => {
  checkout = await makeGitRepository();
  home = await makeTmpHome();
  remote = await fs.mkdtemp(path.join(os.tmpdir(), "nori-migrate-remote-"));
  served = { snapshot: demoLikeSnapshot(), requests: [] };
  registrar = await startV1Registrar(served);
  cleanups.push(checkout.cleanup, home.cleanup, registrar.close, () =>
    fs.rm(remote, { recursive: true, force: true }),
  );
  env = { ...checkout.env, ...home.env, NORI_V1_TOKEN: "nori_acme_test" };
  await exec("git", ["init", "--quiet", "--bare", "--initial-branch=main", remote], { env });
  await checkout.write("README.md", "# org skillsets\n");
  await checkout.commit();
  await checkout.git("remote", "add", "origin", remote);
  await checkout.git("push", "--quiet", "origin", "main");
});
afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((cleanup) => cleanup()));
});

const migrate = (...args: Array<string>) =>
  runCli(
    ["migrate-v1", "--checkout", checkout.root, "--v1-registrar", registrar.url, ...args],
    env,
  );

const json = async (...args: Array<string>) => {
  const result = await migrate(...args, "--json");
  return {
    ...result,
    body: JSON.parse(result.stdout) as { ok: boolean; data: Extract<MigrateResult, { ok: true }> },
  };
};

describe("migrate-v1 --dry-run", () => {
  test("prints a per-unit plan and writes nothing", async () => {
    const result = await migrate("--dry-run");
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toMatch(/^create +skills\/webapp-testing@2\.1\.1$/m);
    expect(result.stdout).toMatch(/^create +skillsets\/high-autonomy@2\.0\.21$/m);
    expect(result.stdout).toMatch(/^cannot-convert +skillsets\/with-mcp@1\.0\.0$/m);
    expect(result.stdout).toMatch(/^skipped +skillsets\/sessions-platform@3\.0\.0$/m);
    expect(result.stdout).toMatch(
      /Plan: 12 create, 0 update, 0 unchanged, 2 cannot-convert, 1 skipped\./,
    );
    expect(await checkout.git("status", "--porcelain")).toBe("");
    expect(await checkout.git("branch", "--list")).toBe("* main");
  });

  test("sends the v1 token and reports a refused one", async () => {
    await migrate("--dry-run");
    expect(served.requests.every((request) => request.auth === "Bearer nori_acme_test")).toBe(true);
    expect(served.requests.every((request) => request.method === "GET")).toBe(true);
    const refused = await runCli(
      ["migrate-v1", "--checkout", checkout.root, "--v1-registrar", registrar.url, "--dry-run"],
      { ...env, NORI_V1_TOKEN: "wrong" },
    );
    expect(refused.exitCode).toBe(1);
    expect(refused.stderr).toMatch(/HTTP 401.*credentials/);
  });

  test("reads the v1 CLI's stored credentials when no token is given", async () => {
    await fs.writeFile(
      path.join(env.HOME as string, ".nori-config.json"),
      JSON.stringify({ auth: { organizationUrl: registrar.url, apiToken: "nori_acme_test" } }),
    );
    const withoutToken = { ...env };
    delete withoutToken.NORI_V1_TOKEN;
    const result = await runCli(
      ["migrate-v1", "--checkout", checkout.root, "--dry-run"],
      withoutToken,
    );
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toMatch(/create +skills\/webapp-testing/);
  });

  test("reports a package whose tarball is missing as cannot-convert and carries on", async () => {
    served.missingTarballs = ["researcher"];
    const result = await migrate("--dry-run");
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toMatch(
      /^cannot-convert +skillsets\/researcher@1\.0\.28\n +! .*HTTP 404/m,
    );
    expect(result.stdout).toMatch(/^create +skillsets\/high-autonomy/m);
  });

  test("JSON output carries the plan with reasons and warnings", async () => {
    const { body } = await json("--dry-run");
    const mcp = body.data.plan.find((entry) => entry.unit === "skillsets/with-mcp");
    expect(mcp?.status).toBe("cannot-convert");
    expect(mcp?.reasons[0]).toMatch(/mcp/);
  });
});

describe("migrate-v1 writing a branch", () => {
  test("writes one commit on the migration branch and leaves main alone", async () => {
    const mainBefore = await checkout.git("rev-parse", "main");
    const result = await migrate();
    expect(result.exitCode).toBe(0);
    expect(await checkout.git("rev-parse", "--abbrev-ref", "HEAD")).toBe("nori/migrate-v1");
    expect(await checkout.git("rev-parse", "main")).toBe(mainBefore);
    expect(await checkout.git("rev-list", "--count", "main..nori/migrate-v1")).toBe("1");
    const manifest = JSON.parse(
      await fs.readFile(path.join(checkout.root, "skillsets/high-autonomy/nori.json"), "utf8"),
    );
    expect(manifest.dependencies.agents).toEqual({ "nori-code-reviewer": "2.1.1" });
    await expect(fs.stat(path.join(checkout.root, "skillsets/with-mcp"))).rejects.toThrow();
    await expect(
      fs.stat(path.join(checkout.root, "skillsets/sessions-platform")),
    ).rejects.toThrow();
    expect(
      await exec("git", ["-C", remote, "branch", "--list"], { env }).then((r) => r.stdout.trim()),
    ).toBe("* main");
    expect(result.stderr).toMatch(/--release/);
  });

  test("is idempotent: a re-run with unchanged v1 makes no commit", async () => {
    await migrate();
    const head = await checkout.git("rev-parse", "HEAD");
    const again = await migrate();
    expect(again.exitCode).toBe(0);
    expect(again.stdout).toMatch(/Plan: 0 create, 0 update, 12 unchanged/);
    expect(again.stdout).toMatch(/Nothing changed on nori\/migrate-v1/);
    expect(await checkout.git("rev-parse", "HEAD")).toBe(head);
  });

  test("a re-run after a v1 upload changes only that unit", async () => {
    await migrate();
    served.snapshot.skills[0] = v1Skill("webapp-testing", "2.1.2");
    const again = await migrate();
    expect(again.stdout).toMatch(/^update +skills\/webapp-testing@2\.1\.2$/m);
    expect(again.stdout).toMatch(/Plan: 0 create, 1 update, 11 unchanged/);
    const changed = await checkout.git("diff", "--name-only", "HEAD~1", "HEAD");
    expect(changed.split("\n").sort()).toEqual([
      ".nori-migrate-v1.json",
      "skills/webapp-testing/nori.json",
    ]);
  });

  test("the migrated tree releases with the client's own release build", async () => {
    await migrate();
    await checkout.git("checkout", "--quiet", "main");
    await checkout.git("merge", "--quiet", "--ff-only", "nori/migrate-v1");
    await checkout.git("push", "--quiet", "origin", "main");
    await fs
      .writeFile(
        path.join(env.NORI_HOME as string, "config.json"),
        JSON.stringify({ repository: [checkout.root] }),
      )
      .catch(async () => {
        await fs.mkdir(env.NORI_HOME as string, { recursive: true });
        await fs.writeFile(
          path.join(env.NORI_HOME as string, "config.json"),
          JSON.stringify({ repository: [checkout.root] }),
        );
      });
    for (const unit of [
      "skills/webapp-testing",
      "skills/nori-design",
      "agents/nori-code-reviewer",
      "skillsets/high-autonomy",
    ]) {
      const released = await runCli(["release", unit], env);
      expect(released.exitCode, released.stderr).toBe(0);
      const tag = /Created (\S+)\./.exec(released.stdout)?.[1] as string;
      await checkout.git("push", "--quiet", "origin", `refs/tags/${tag}`);
    }
  });

  test("commits files a unit's own .gitignore would hide", async () => {
    served.snapshot.skills.push(
      v1Skill("built", "1.0.0", { ".gitignore": "*.js\n", "scripts/run.js": "run()\n" }),
    );
    await migrate();
    expect(await checkout.git("ls-files", "skills/built")).toBe(
      [
        "skills/built/.gitignore",
        "skills/built/SKILL.md",
        "skills/built/nori.json",
        "skills/built/scripts/run.js",
      ].join("\n"),
    );
  });

  test("keeps the executable bit of v1 scripts, and a re-run sees the unit unchanged", async () => {
    served.snapshot.skills.push(v1Skill("scripted", "1.0.0", { "scripts/run.sh": "#!/bin/sh\n" }));
    await migrate();
    expect(await checkout.git("ls-files", "--stage", "skills/scripted/scripts/run.sh")).toMatch(
      /^100755 /,
    );
    const again = await migrate();
    expect(again.stdout).toMatch(/^unchanged +skills\/scripted@1\.0\.0$/m);
  });

  test("commits files whose names Git would quote", async () => {
    const names = ["templates/r\u00e9sum\u00e9.md", "\u65e5\u672c\u8a9e.md", 'say "hi".md'];
    served.snapshot.skills.push(
      v1Skill("intl", "1.0.0", Object.fromEntries(names.map((name) => [name, `${name}\n`]))),
    );
    const result = await migrate();
    expect(result.exitCode).toBe(0);
    const committed = (await checkout.git("ls-tree", "-r", "-z", "--name-only", "HEAD"))
      .split("\0")
      .filter((name) => name.startsWith("skills/intl/"));
    expect(committed.sort()).toEqual(
      ["SKILL.md", "nori.json", ...names].map((name) => `skills/intl/${name}`).sort(),
    );
    expect((await migrate()).stdout).toMatch(/Plan: 0 create, 0 update, 13 unchanged/);
  });

  test("commits a plan too long for one command-line argument, notes included", async () => {
    const skills = Array.from({ length: 120 }, (_, i) =>
      v1Skill(`shared-team-skill-${i}`, "1.4.0"),
    );
    const pins = Object.fromEntries(skills.map((skill) => [skill.name, "1.0.0"]));
    served.snapshot = {
      skills,
      subagents: [],
      skillsets: Array.from({ length: 12 }, (_, i) =>
        v1Package("skillset", `team-${i}`, "1.0.0", {
          "nori.json": v1SkillsetManifest(`team-${i}`, "1.0.0", {
            dependencies: { skills: pins },
          }),
          "AGENTS.md": "# team\n",
        }),
      ),
    };
    const result = await migrate();
    expect(result.stderr).not.toMatch(/E2BIG/);
    expect(result.exitCode).toBe(0);
    const message = await checkout.git("log", "-1", "--format=%B");
    expect(message.split("\n")[0]).toBe("Migrate 132 units from the v1 registry");
    expect(message.length).toBeGreaterThan(128 * 1024);
    expect(message).toMatch(/\| `skillsets\/team-9` \| 1\.0\.0 \| create \|/);
  });

  test("a run that cannot commit leaves the checkout clean, so it can be run again", async () => {
    await migrate();
    const head = await checkout.git("rev-parse", "HEAD");
    served.snapshot.skills[0] = v1Skill("webapp-testing", "2.1.2", { "extra/new.md": "new\n" });
    served.snapshot.skills.push(v1Skill("brand-new", "1.0.0"));
    const hook = path.join(checkout.root, ".git/hooks/pre-commit");
    await fs.mkdir(path.dirname(hook), { recursive: true });
    await fs.writeFile(hook, "#!/bin/sh\necho commits are blocked here >&2\nexit 1\n", {
      mode: 0o755,
    });

    const failed = await migrate();
    expect(failed.exitCode).toBe(1);
    expect(failed.stderr).toMatch(/commits are blocked here/);
    expect(await checkout.git("rev-parse", "HEAD")).toBe(head);
    expect(await checkout.git("status", "--porcelain")).toBe("");
    expect((await migrate("--dry-run")).stdout).toMatch(/Plan: 1 create, 1 update, 11 unchanged/);

    await fs.rm(hook);
    const retried = await migrate();
    expect(retried.exitCode).toBe(0);
    expect(retried.stdout).toMatch(/Plan: 1 create, 1 update, 11 unchanged/);
  });

  test("a re-run after the branch merged keeps edits main has gained since", async () => {
    await migrate();
    await checkout.git("checkout", "--quiet", "main");
    await checkout.git("merge", "--quiet", "--ff-only", "nori/migrate-v1");
    await checkout.write("skills/webapp-testing/SKILL.md", "edited in v2\n");
    await checkout.commit();
    served.snapshot.skills[0] = v1Skill("webapp-testing", "2.1.2");
    served.snapshot.skills.push(v1Skill("late", "1.0.0"));

    const again = await migrate();
    expect(again.exitCode).toBe(0);
    expect(again.stdout).toMatch(/^cannot-convert skills\/webapp-testing@2\.1\.2$/m);
    expect(again.stdout).toMatch(/edited in v2 since the last migration and v1 changed too/);
    expect(again.stdout).toMatch(/^create +skills\/late@1\.0\.0$/m);
    await checkout.git("checkout", "--quiet", "main");
    await checkout.git("merge", "--quiet", "--ff-only", "nori/migrate-v1");
    expect(await checkout.git("show", "main:skills/webapp-testing/SKILL.md")).toBe("edited in v2");
  });

  test("refuses an unmerged migration branch that main has moved past", async () => {
    await migrate();
    const branch = await checkout.git("rev-parse", "nori/migrate-v1");
    await checkout.git("checkout", "--quiet", "main");
    await checkout.write("skills/webapp-testing/SKILL.md", "written in v2\n");
    await checkout.commit();
    served.snapshot.skills.push(v1Skill("late", "1.0.0"));

    const again = await migrate();
    expect(again.exitCode).toBe(1);
    expect(again.stderr).toMatch(/nori\/migrate-v1 and main have diverged/);
    expect(await checkout.git("rev-parse", "nori/migrate-v1")).toBe(branch);
    expect(await checkout.git("rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
  });

  test("refuses a dirty checkout and an unsafe branch", async () => {
    await checkout.write("stray.txt", "x");
    expect((await migrate()).stderr).toMatch(/uncommitted changes/);
    await fs.rm(path.join(checkout.root, "stray.txt"));
    const main = await migrate("--branch", "main");
    expect(main.exitCode).toBe(2);
    expect(main.stderr).toMatch(/refusing to write the migration onto main/);
  });

  test("refuses to combine modes", async () => {
    expect((await migrate("--dry-run", "--submit")).exitCode).toBe(2);
  });
});

describe("migrate-v1 --submit", () => {
  test("pushes only the migration branch to a non-GitHub remote and says how to merge", async () => {
    const mainBefore = (
      await exec("git", ["-C", remote, "rev-parse", "main"], { env })
    ).stdout.trim();
    const result = await migrate("--submit");
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toMatch(/Pushed nori\/migrate-v1 to origin/);
    expect(result.stderr).toMatch(/not on GitHub/);
    const branches = (await exec("git", ["-C", remote, "branch", "--list"], { env })).stdout;
    expect(branches).toMatch(/nori\/migrate-v1/);
    expect((await exec("git", ["-C", remote, "rev-parse", "main"], { env })).stdout.trim()).toBe(
      mainBefore,
    );
  });

  test("opens a GitHub pull request for a GitHub remote", async () => {
    const pulls: Array<{ url?: string; auth?: string; body: { body?: string } }> = [];
    const github = http.createServer((req, res) => {
      let body = "";
      req.on("data", (chunk) => (body += chunk));
      req.on("end", () => {
        pulls.push({
          url: req.url,
          auth: req.headers.authorization,
          body: JSON.parse(body || "{}"),
        });
        res
          .writeHead(201, { "content-type": "application/json" })
          .end(JSON.stringify({ html_url: "https://github.com/acme/skillsets/pull/7", number: 7 }));
      });
    });
    await new Promise<void>((resolve) => github.listen(0, "127.0.0.1", resolve));
    cleanups.push(() => new Promise((resolve) => github.close(() => resolve())));
    // The remote is spelled as GitHub but rewritten by Git to the local bare repository.
    await checkout.git("remote", "set-url", "origin", "https://github.com/acme/skillsets.git");
    await checkout.git(
      "config",
      "url." + remote + ".insteadOf",
      "https://github.com/acme/skillsets.git",
    );
    const result = await runCli(
      ["migrate-v1", "--checkout", checkout.root, "--v1-registrar", registrar.url, "--submit"],
      {
        ...env,
        GITHUB_TOKEN: "ghs_test",
        NORI_GITHUB_API_URL: `http://127.0.0.1:${(github.address() as AddressInfo).port}`,
      },
    );
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toMatch(/Opened https:\/\/github\.com\/acme\/skillsets\/pull\/7/);
    expect(pulls).toHaveLength(1);
    expect(pulls[0]).toMatchObject({
      url: "/repos/acme/skillsets/pulls",
      auth: "Bearer ghs_test",
      body: { head: "nori/migrate-v1", base: "main" },
    });
    expect(pulls[0]?.body.body).toMatch(/\| `skillsets\/with-mcp` \| 1\.0\.0 \| cannot-convert \|/);
  });
});

/**
 * A registrar-v2 that serves the remote repository: `POST /api/publish` runs the real release build
 * on the remote's `main` in a clone of its own, and pushes the tag. As on a deployed registrar, a
 * version released from an older `main` is a conflict.
 */
const startV2Registrar = async (
  refused: ReadonlyArray<string> = [],
): Promise<{ env: NodeJS.ProcessEnv; published: Array<string> }> => {
  const server = await makeTmpHome();
  const clone = path.join(server.home, "clone");
  await exec("git", ["clone", "--quiet", remote, clone], { env });
  const serverEnv = { ...checkout.env, ...server.env };
  const selected = ["config", "set", "repository", "--value", clone];
  expect((await runCli(selected, serverEnv)).exitCode).toBe(0);
  const published: Array<string> = [];
  const publish = async (unit: string): Promise<{ status: number; body: unknown }> => {
    const refusal = (message: string) => ({ status: 409, body: { error: { message } } });
    if (refused.includes(unit)) return refusal("refused by the registrar");
    const result = await runCli(["release", unit, "--json"], serverEnv);
    const { ok, data, error } = JSON.parse(result.stdout);
    if (!ok) return refusal(error.message);
    if (data.created) {
      await exec("git", ["-C", clone, "push", "--quiet", "origin", `refs/tags/${data.tag}`], {
        env,
      });
      published.push(data.tag);
    }
    return { status: 201, body: data };
  };
  const api = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      void publish((JSON.parse(body) as { unit: string }).unit).then((answer) =>
        res
          .writeHead(answer.status, { "content-type": "application/json" })
          .end(JSON.stringify(answer.body)),
      );
    });
  });
  await new Promise<void>((resolve) => api.listen(0, "127.0.0.1", resolve));
  cleanups.push(server.cleanup, () => new Promise((resolve) => api.close(() => resolve())));
  return {
    env: {
      ...env,
      NORI_REGISTRAR: `http://127.0.0.1:${(api.address() as AddressInfo).port}`,
      NORI_TOKEN: "nori_acme_v2",
    },
    published,
  };
};

/** Writes the migration and takes it to the remote's `main`, as an operator does. */
const migrateToMain = async (): Promise<void> => {
  expect((await migrate()).exitCode).toBe(0);
  await checkout.git("checkout", "--quiet", "main");
  await checkout.git("merge", "--quiet", "--ff-only", "nori/migrate-v1");
  await checkout.git("push", "--quiet", "origin", "main");
};

const release = (releaseEnv: NodeJS.ProcessEnv, ...args: Array<string>) =>
  runCli(["migrate-v1", "--checkout", checkout.root, "--release", ...args], releaseEnv);

describe("migrate-v1 --release", { timeout: 30_000 }, () => {
  test("publishes every migrated unit through the v2 registrar, shared units first", async () => {
    await migrate();
    await checkout.git("checkout", "--quiet", "main");
    await checkout.git("merge", "--quiet", "--ff-only", "nori/migrate-v1");
    const published: Array<string> = [];
    const v2 = http.createServer((req, res) => {
      let body = "";
      req.on("data", (chunk) => (body += chunk));
      req.on("end", () => {
        const { unit } = JSON.parse(body) as { unit: string };
        published.push(unit);
        res.writeHead(201, { "content-type": "application/json" }).end(
          JSON.stringify({
            unit,
            version: "1.0.0",
            tag: `${unit}@1.0.0`,
            commit: "c",
            created: true,
          }),
        );
      });
    });
    await new Promise<void>((resolve) => v2.listen(0, "127.0.0.1", resolve));
    cleanups.push(() => new Promise((resolve) => v2.close(() => resolve())));
    const result = await runCli(["migrate-v1", "--checkout", checkout.root, "--release"], {
      ...env,
      NORI_REGISTRAR: `http://127.0.0.1:${(v2.address() as AddressInfo).port}`,
      NORI_TOKEN: "nori_acme_v2",
    });
    expect(result.exitCode).toBe(0);
    expect(published).toHaveLength(12);
    const firstSkillset = published.findIndex((unit) => unit.startsWith("skillsets/"));
    expect(published.slice(firstSkillset).every((unit) => unit.startsWith("skillsets/"))).toBe(
      true,
    );
    expect(published).not.toContain("skillsets/sessions-platform");
  });

  test("after a later copy, releases only what changed and accepts the rest as released", async () => {
    const v2 = await startV2Registrar();
    await migrateToMain();
    const first = await release(v2.env);
    expect(first.exitCode).toBe(0);
    expect(v2.published).toHaveLength(12);

    served.snapshot.skills.push(v1Skill("late", "1.0.0"));
    served.snapshot.skills[4] = v1Skill("organizing-work-into-linear", "1.0.3");
    await migrateToMain();
    const again = await release(v2.env);
    expect(again.stdout).not.toMatch(/FAILED/);
    expect(again.exitCode).toBe(0);
    expect(v2.published.slice(12)).toEqual([
      "skills/late@1.0.0",
      "skills/organizing-work-into-linear@1.0.3",
    ]);
    expect(again.stdout).toMatch(/^ok +skillsets\/growth-ops +already released .*@1\.0\.75$/m);
  });

  test("names a skillset whose release still ships an older dependency, until its version is raised", async () => {
    const v2 = await startV2Registrar();
    await migrateToMain();
    await release(v2.env);
    served.snapshot.skills[0] = v1Skill("webapp-testing", "2.1.2", { "SKILL.md": "newer\n" });
    await migrateToMain();

    const stale = await release(v2.env);
    expect(stale.exitCode).toBe(1);
    const failed = stale.stdout.split("\n").filter((line) => line.startsWith("FAILED"));
    expect(failed.map((line) => line.split(/ +/)[1])).toEqual([
      "skillsets/high-autonomy",
      "skillsets/researcher",
    ]);
    expect(failed[0]).toMatch(/skills\/webapp-testing 2\.1\.1, .* 2\.1\.2/);
    expect(failed[0]).toMatch(/raise the version/i);

    for (const [name, from, to] of [
      ["high-autonomy", "2.0.21", "2.0.22"],
      ["researcher", "1.0.28", "1.0.29"],
    ] as const) {
      const file = `skillsets/${name}/nori.json`;
      const source = await fs.readFile(path.join(checkout.root, file), "utf8");
      await checkout.write(file, source.replace(`"version": "${from}"`, `"version": "${to}"`));
    }
    await checkout.commit();
    await checkout.git("push", "--quiet", "origin", "main");
    expect((await release(v2.env)).exitCode).toBe(0);
    const shipped = await exec(
      "git",
      [
        "-C",
        remote,
        "show",
        "refs/tags/skillsets/high-autonomy@2.0.22:skillsets/high-autonomy/skills/webapp-testing/SKILL.md",
      ],
      { env },
    );
    expect(shipped.stdout).toBe("newer\n");
  });

  test("does not take a unit edited on main without a new version as released", async () => {
    const v2 = await startV2Registrar();
    await migrateToMain();
    await release(v2.env);
    await checkout.write("skills/nori-design/SKILL.md", "edited in v2\n");
    await checkout.write("skillsets/video-editor/AGENTS.md", "edited in v2\n");
    await checkout.commit();
    await checkout.git("push", "--quiet", "origin", "main");
    const result = await release(v2.env);
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toMatch(/^FAILED +skills\/nori-design .*other content/m);
    expect(result.stdout).toMatch(/^FAILED +skillsets\/video-editor .*other content/m);
    expect(result.stdout.match(/^FAILED/gm)).toHaveLength(2);
  });

  test("releases a shared unit after the shared units it depends on", async () => {
    const depending = v1Skill("a-composite", "1.0.0", {
      "nori.json": JSON.stringify({
        name: "a-composite",
        version: "1.0.0",
        type: "skill",
        dependencies: {
          skills: { "webapp-testing": "2.1.1" },
          subagents: { "nori-code-reviewer": "2.1.1" },
        },
      }),
    });
    served.snapshot.skills.push(depending);
    served.snapshot.skillsets.push(
      v1Package("skillset", "composed", "1.0.0", {
        "nori.json": v1SkillsetManifest("composed", "1.0.0", {
          dependencies: { skills: { "a-composite": "1.0.0" } },
        }),
        "AGENTS.md": "# composed\n",
      }),
    );
    const v2 = await startV2Registrar();
    await migrateToMain();
    const result = await release(v2.env);
    expect(result.stdout).not.toMatch(/FAILED/);
    expect(result.exitCode).toBe(0);
    expect(v2.published).toHaveLength(14);
  });

  test("exits non-zero when a unit was not released, and still reports every unit", async () => {
    const v2 = await startV2Registrar(["agents/nori-web-researcher"]);
    await migrateToMain();
    const result = await release(v2.env, "--json");
    expect(result.exitCode).toBe(1);
    const body = JSON.parse(result.stdout);
    expect(body.ok).toBe(false);
    expect(body.error.message).toMatch(/1 of 12/);
    expect(body.data.released.filter((unit: { ok: boolean }) => !unit.ok)).toEqual([
      {
        unit: "agents/nori-web-researcher",
        ok: false,
        detail: expect.stringMatching(/refused by the registrar/),
      },
    ]);
  });

  test("refuses to release from anywhere but main", async () => {
    await migrate();
    const result = await runCli(["migrate-v1", "--checkout", checkout.root, "--release"], env);
    expect(result.stderr).toMatch(/check out main/);
  });
});
