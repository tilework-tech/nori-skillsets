import { execFile, spawn } from "node:child_process";
import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { promisify } from "node:util";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { saveCredentials } from "../core/credentials.js";
import { tagRelease } from "../testing/gitRepository.js";
import { runCli } from "../testing/runCli.js";
import { makeTmpHome, type TmpHome } from "../testing/tmpHome.js";

const exec = promisify(execFile);
const token = `nori_testorg_${"a".repeat(64)}`;
let tmp: TmpHome;
let env: NodeJS.ProcessEnv;
let source: string;
const servers: http.Server[] = [];

const git = async (cwd: string, ...args: string[]): Promise<string> =>
  (await exec("git", args, { cwd, env, timeout: 15_000 })).stdout.trim();

beforeEach(async () => {
  tmp = await makeTmpHome();
  env = {
    PATH: process.env.PATH,
    ...tmp.env,
    HOME: tmp.home,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: path.join(tmp.home, "gitconfig"),
    GIT_TERMINAL_PROMPT: "0",
    GIT_AUTHOR_NAME: "Test Author",
    GIT_AUTHOR_EMAIL: "test@example.invalid",
    GIT_COMMITTER_NAME: "Test Author",
    GIT_COMMITTER_EMAIL: "test@example.invalid",
  };
  source = path.join(tmp.home, "source");
  await fs.mkdir(source);
  await git(source, "init", "-b", "main");
  await fs.writeFile(path.join(source, "README.md"), "authored repository\n");
  await git(source, "add", ".");
  await git(source, "commit", "-m", "Initial source");
});
afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(async (server) => {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve())),
      );
    }),
  );
  await tmp.cleanup();
});

const serve = async (handler: http.RequestListener): Promise<string> => {
  const server = http.createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("Missing HTTP test port");
  return `http://127.0.0.1:${address.port}`;
};

const registrarServer = async () => {
  const root = path.join(tmp.home, "http-root");
  await fs.mkdir(path.join(root, "git"), { recursive: true });
  const bare = path.join(root, "git/repository.git");
  await git(tmp.home, "clone", "--bare", source, bare);
  await git(bare, "config", "http.receivepack", "true");
  const observed: Array<{ path: string; authorization: string }> = [];
  const backendErrors: string[] = [];
  const behavior = { cloneUrl: "", redirectGit: "", redirectSetup: "" };
  const base = await serve((req, res) => {
    const url = new URL(req.url ?? "/", "http://fixture.invalid");
    const authorization = req.headers.authorization ?? "";
    observed.push({ path: url.pathname, authorization });
    if (url.pathname === "/api/setup") {
      if (authorization !== `Bearer ${token}`) {
        res.writeHead(401).end();
        return;
      }
      if (behavior.redirectSetup) {
        res.writeHead(302, { location: behavior.redirectSetup }).end();
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ mode: "local", needsSetup: false, cloneUrl: behavior.cloneUrl }));
      return;
    }
    const decoded = authorization.startsWith("Basic ")
      ? Buffer.from(authorization.slice(6), "base64").toString()
      : "";
    if (!decoded.endsWith(`:${token}`)) {
      res.writeHead(401, { "www-authenticate": 'Basic realm="nori-skillsets"' }).end();
      return;
    }
    if (behavior.redirectGit) {
      res.writeHead(302, { location: behavior.redirectGit }).end();
      return;
    }
    const backend = spawn("git", ["http-backend"], {
      env: {
        ...env,
        GIT_PROJECT_ROOT: root,
        GIT_HTTP_EXPORT_ALL: "1",
        PATH_INFO: url.pathname,
        QUERY_STRING: url.search.slice(1),
        REQUEST_METHOD: req.method,
        CONTENT_TYPE: req.headers["content-type"] ?? "",
        CONTENT_LENGTH: req.headers["content-length"] ?? "",
        REMOTE_USER: "nori",
      },
      stdio: "pipe",
    });
    const chunks: Buffer[] = [];
    backend.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    backend.stderr.on("data", (chunk: Buffer) => backendErrors.push(chunk.toString()));
    backend.on("error", () => res.writeHead(500).end());
    backend.on("close", () => {
      const output = Buffer.concat(chunks);
      const split = output.indexOf("\r\n\r\n");
      if (split < 0) {
        res.writeHead(500).end();
        return;
      }
      for (const line of output.subarray(0, split).toString().split("\r\n")) {
        const colon = line.indexOf(":");
        const key = line.slice(0, colon);
        const value = line.slice(colon + 1).trim();
        if (key.toLowerCase() === "status") res.statusCode = Number(value.split(" ")[0]);
        else res.setHeader(key, value);
      }
      res.end(output.subarray(split + 4));
    });
    req.pipe(backend.stdin);
  });
  behavior.cloneUrl = `${base}/git/repository.git`;
  await saveCredentials({ registrar: base, token }, env);
  return { base, bare, observed, behavior, backendErrors };
};

describe("Git repository cloning", () => {
  test("clones a local whole repository and selects it explicitly through relative configuration", async () => {
    const destination = path.join(tmp.home, "checkout");
    const result = await runCli(["clone", source, destination, "--json"], env, tmp.home);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain(destination);
    expect(await fs.readFile(path.join(destination, "README.md"), "utf8")).toBe(
      "authored repository\n",
    );
    expect(await git(destination, "remote", "get-url", "origin")).toBe(source);
    expect(await git(destination, "rev-parse", "HEAD")).toBe(
      await git(source, "rev-parse", "HEAD"),
    );
    expect(
      (await runCli(["config", "set", "repository", "--value", "./checkout"], env, tmp.home))
        .exitCode,
    ).toBe(0);
    const config = await runCli(["config", "get", "repository"], env, source);
    expect(config.exitCode).toBe(0);
    expect(config.stdout).toContain(destination);
  });

  test("refuses an occupied destination without modifying its content", async () => {
    const destination = path.join(tmp.home, "occupied");
    await fs.mkdir(destination);
    await fs.writeFile(path.join(destination, "mine.txt"), "keep exactly");
    const result = await runCli(["clone", source, destination], env, tmp.home);
    expect(result.exitCode).toBe(1);
    expect(result.stdout + result.stderr).toMatch(/occupied|not empty|already exists/i);
    expect(await fs.readdir(destination)).toEqual(["mine.txt"]);
    expect(await fs.readFile(path.join(destination, "mine.txt"), "utf8")).toBe("keep exactly");
  });

  test("clone does not change an already configured repository", async () => {
    expect(
      (await runCli(["config", "set", "repository", "--value", source], env, tmp.home)).exitCode,
    ).toBe(0);
    expect(
      (await runCli(["clone", source, path.join(tmp.home, "other")], env, tmp.home)).exitCode,
    ).toBe(0);
    expect((await runCli(["config", "get", "repository"], env, tmp.home)).stdout).toContain(source);
  });

  test("does not classify a destination name as an HTTP redirect", async () => {
    const host = await serve((_req, res) => res.writeHead(404).end());
    const result = await runCli(
      ["clone", `${host}/missing.git`, path.join(tmp.home, "redirected")],
      env,
      tmp.home,
    );
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("Repository clone failed");
  });

  test("failed clone cleans up its newly created destination", async () => {
    const destination = path.join(tmp.home, "failed");
    const result = await runCli(
      ["clone", path.join(tmp.home, "missing.git"), destination],
      env,
      tmp.home,
    );
    expect(result.exitCode).toBe(1);
    expect(result.stdout + result.stderr).toMatch(/repository|clone/i);
    expect(await fs.stat(destination).catch(() => null)).toBeNull();
  });
});

describe("registrar authenticated Git transport", () => {
  test("discovery, clone, ordinary fetch and push share credentials, with no cache surviving logout", async () => {
    const fixture = await registrarServer();
    const cache = path.join(tmp.home, "unwanted-credentials");
    await git(tmp.home, "config", "--global", "credential.helper", `store --file=${cache}`);
    const destination = path.join(tmp.home, "authenticated");
    const trace = path.join(tmp.home, "git-trace.jsonl");
    env.GIT_TRACE2_EVENT = trace;
    const result = await runCli(["clone", "--registrar", fixture.base, destination], env, tmp.home);
    const gitErrors = (await fs.readFile(trace, "utf8"))
      .split("\n")
      .filter((line) => line.includes('"event":"error"'));
    expect(
      result.exitCode,
      [result.stderr, ...fixture.backendErrors, ...gitErrors].join("\n"),
    ).toBe(0);
    expect(result.stdout + result.stderr).not.toContain(token);
    expect(await git(destination, "remote", "get-url", "origin")).toBe(fixture.behavior.cloneUrl);
    expect(await fs.readFile(path.join(destination, ".git/config"), "utf8")).not.toContain(token);
    await git(destination, "fetch", "origin");
    await fs.writeFile(path.join(destination, "pushed.txt"), "ordinary git publication");
    await git(destination, "add", ".");
    await git(destination, "commit", "-m", "Plain Git commit");
    await git(destination, "push", "origin", "HEAD:main");
    expect(await git(fixture.bare, "show", "main:pushed.txt")).toBe("ordinary git publication");
    expect(
      fixture.observed.some(
        (r) => r.path === "/api/setup" && r.authorization === `Bearer ${token}`,
      ),
    ).toBe(true);
    expect(await fs.readFile(cache, "utf8").catch(() => "")).not.toContain(token);
    expect((await runCli(["config", "logout"], env, tmp.home)).exitCode).toBe(0);
    await expect(git(destination, "fetch", "origin")).rejects.toThrow();
  }, 30_000);

  test("layer reads a release from the registrar's Git URL with scoped credentials and no clone", async () => {
    const fixture = await registrarServer();
    await fs.mkdir(path.join(source, "skillsets/team"), { recursive: true });
    await fs.writeFile(
      path.join(source, "skillsets/team/nori.json"),
      JSON.stringify({ name: "team", version: "1.0.0", type: "skillset" }),
    );
    await fs.writeFile(path.join(source, "skillsets/team/AGENTS.md"), "released over HTTP\n");
    await git(source, "add", ".");
    await git(source, "commit", "-m", "Team");
    await tagRelease({ root: source, env }, "skillsets/team", "1.0.0");
    await git(source, "push", fixture.bare, "main", "refs/tags/*:refs/tags/*");
    const project = path.join(tmp.home, "project");
    await fs.mkdir(project);

    expect(
      (
        await runCli(
          ["config", "set", "repository", "--value", fixture.behavior.cloneUrl],
          env,
          project,
        )
      ).exitCode,
    ).toBe(0);
    const result = await runCli(["layer", "team", "--agent", "claude"], env, project);

    expect(result.exitCode, [result.stderr, ...fixture.backendErrors].join("\n")).toBe(0);
    expect(await fs.readFile(path.join(project, "CLAUDE.md"), "utf8")).toContain(
      "released over HTTP",
    );
    expect(
      fixture.observed.some(
        (request) =>
          request.path.startsWith("/git/repository.git/") &&
          request.authorization.startsWith("Basic "),
      ),
    ).toBe(true);
    expect(result.stdout + result.stderr).not.toContain(token);
    expect(
      await fs.readFile(path.join(tmp.home, "gitconfig"), "utf8").catch(() => ""),
    ).not.toContain(token);
  }, 30_000);

  test("layer through a checkout uses the checkout's own Git configuration", async () => {
    // A CI checkout authenticates with a header in its own config, and holds no nori login.
    const fixture = await registrarServer();
    await fs.mkdir(path.join(source, "skillsets/team"), { recursive: true });
    await fs.writeFile(
      path.join(source, "skillsets/team/nori.json"),
      JSON.stringify({ name: "team", version: "1.0.0", type: "skillset" }),
    );
    await fs.writeFile(path.join(source, "skillsets/team/AGENTS.md"), "read through CI auth\n");
    await git(source, "add", ".");
    await git(source, "commit", "-m", "Team");
    await tagRelease({ root: source, env }, "skillsets/team", "1.0.0");
    await git(source, "push", fixture.bare, "main", "refs/tags/*:refs/tags/*");
    const header = `Authorization: Basic ${Buffer.from(`ci:${token}`).toString("base64")}`;
    const checkout = path.join(tmp.home, "ci-checkout");
    await git(
      tmp.home,
      "clone",
      "--config",
      `http.${fixture.behavior.cloneUrl}.extraHeader=${header}`,
      fixture.behavior.cloneUrl,
      checkout,
    );
    expect((await runCli(["config", "logout"], env, tmp.home)).exitCode).toBe(0);
    const project = path.join(tmp.home, "ci-project");
    await fs.mkdir(project);
    await runCli(["config", "set", "repository", "--value", checkout], env, project);

    const result = await runCli(["layer", "team", "--agent", "claude"], env, project);

    expect(result.exitCode, [result.stderr, ...fixture.backendErrors].join("\n")).toBe(0);
    expect(await fs.readFile(path.join(project, "CLAUDE.md"), "utf8")).toContain(
      "read through CI auth",
    );
  }, 30_000);

  test("a changed origin cannot receive nori-skillsets credentials", async () => {
    const fixture = await registrarServer();
    const received: string[] = [];
    const other = await serve((req, res) => {
      received.push(req.headers.authorization ?? "");
      res.writeHead(401, { "www-authenticate": 'Basic realm="Other"' }).end();
    });
    const destination = path.join(tmp.home, "changed-origin");
    expect(
      (await runCli(["clone", "--registrar", fixture.base, destination], env, tmp.home)).exitCode,
    ).toBe(0);
    await git(destination, "remote", "set-url", "origin", `${other}/git/repository.git`);
    await expect(git(destination, "fetch", "origin")).rejects.toThrow();
    expect(received.length).toBeGreaterThan(0);
    expect(received.every((value) => value === "")).toBe(true);
  }, 30_000);

  test.each(["setup", "git"] as const)(
    "refuses authenticated %s redirects without offering credentials to the target",
    async (kind) => {
      const fixture = await registrarServer();
      const received: string[] = [];
      const other = await serve((req, res) => {
        received.push(req.headers.authorization ?? "");
        res.writeHead(401, { "www-authenticate": 'Basic realm="Other"' }).end();
      });
      if (kind === "setup") fixture.behavior.redirectSetup = `${other}/api/setup`;
      else
        fixture.behavior.redirectGit = `${other}/git/repository.git/info/refs?service=git-upload-pack`;
      const result = await runCli(
        ["clone", "--registrar", fixture.base, path.join(tmp.home, "redirected")],
        env,
        tmp.home,
      );
      expect(result.exitCode).toBe(1);
      expect(result.stdout + result.stderr).toMatch(/redirect/i);
      expect(result.stdout + result.stderr).not.toContain(token);
      expect(received).toEqual([]);
    },
    30_000,
  );

  test("discovery cannot lend registrar credentials to an unrelated Git endpoint", async () => {
    const fixture = await registrarServer();
    const received: string[] = [];
    const other = await serve((req, res) => {
      received.push(req.headers.authorization ?? "");
      res.writeHead(401, { "www-authenticate": 'Basic realm="Other"' }).end();
    });
    fixture.behavior.cloneUrl = `${other}/git/repository.git`;
    const result = await runCli(
      ["clone", "--registrar", fixture.base, path.join(tmp.home, "unrelated")],
      env,
      tmp.home,
    );
    expect(result.exitCode).toBe(1);
    expect(result.stdout + result.stderr).not.toContain(token);
    expect(received.every((value) => value === "")).toBe(true);
  }, 30_000);
});
