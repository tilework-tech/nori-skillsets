import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { packageVersion } from "../core/pkg.js";

const execFileAsync = promisify(execFile);

const scripts = fileURLToPath(new URL("../../scripts/", import.meta.url));
const installer = path.join(scripts, "install.sh");
const packager = path.join(scripts, "package-release.sh");

type Run = { code: number | null; stdout: string; stderr: string };

let scratch: string;
let home: string;
let binDir: string;
let installDir: string;

const collect = (child: ReturnType<typeof spawn>, stdin: string | undefined): Promise<Run> => {
  let stdout = "";
  let stderr = "";
  child.stdout?.on("data", (chunk: Buffer) => {
    stdout += chunk.toString();
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    stderr += chunk.toString();
  });
  child.stdin?.end(stdin);
  return new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (code) => {
      resolve({ code, stdout, stderr });
    });
  });
};

/** Pipes script text into `sh` on stdin, exactly as `curl -fsSL .../install.sh | sh` does. */
const pipeToSh = (text: string, env: NodeJS.ProcessEnv): Promise<Run> =>
  collect(spawn("/bin/sh", [], { env, stdio: "pipe" }), text);

const installEnv = (release: string, overrides: NodeJS.ProcessEnv): NodeJS.ProcessEnv => ({
  PATH: process.env.PATH,
  HOME: home,
  NORI_SKILLSETS_BASE_URL: `file://${release}`,
  NORI_SKILLSETS_INSTALL_DIR: installDir,
  NORI_SKILLSETS_BIN_DIR: binDir,
  ...overrides,
});

const install = async (release: string, overrides: NodeJS.ProcessEnv = {}): Promise<Run> =>
  pipeToSh(await fs.readFile(installer, "utf8"), installEnv(release, overrides));

const runFile = async (file: string, args: Array<string> = []): Promise<string> => {
  const { stdout } = await execFileAsync(file, args, {
    env: { PATH: process.env.PATH, HOME: home, NORI_HOME: path.join(home, ".nori") },
  });
  return stdout;
};

const runInstalled = (bin: string, args: Array<string> = []): Promise<string> =>
  runFile(path.join(binDir, bin), args);

const sha256 = async (file: string): Promise<string> =>
  createHash("sha256")
    .update(await fs.readFile(file))
    .digest("hex");

/**
 * Publishes a minimal release of `version` into `release`: a tarball whose commands print the
 * version they were built as followed by the real path of the program, its checksum, and `latest`
 * when given. `withBuild: false` publishes a tarball that has no CLI in it.
 */
const publishStub = async (
  release: string,
  version: string,
  latest?: string,
  { withBuild = true }: { withBuild?: boolean } = {},
): Promise<void> => {
  const name = `nori-skillsets-${version}`;
  const staging = path.join(scratch, `stage-${version}`);
  const root = path.join(staging, name);
  await fs.mkdir(path.join(root, "dist", "cli"), { recursive: true });
  await fs.writeFile(
    path.join(root, "package.json"),
    JSON.stringify({
      name: "nori-skillsets",
      version,
      type: "module",
      bin: {
        "nori-skillsets": "./dist/cli/bin.js",
        "nori-skillset": "./dist/cli/bin.js",
        sks: "./dist/cli/bin.js",
      },
    }),
  );
  if (withBuild) {
    const bin = path.join(root, "dist", "cli", "bin.js");
    await fs.writeFile(
      bin,
      [
        "#!/usr/bin/env node",
        'import { realpathSync } from "node:fs";',
        'import { fileURLToPath } from "node:url";',
        `console.log(${JSON.stringify(version)}, realpathSync(fileURLToPath(import.meta.url)));`,
        "",
      ].join("\n"),
    );
    await fs.chmod(bin, 0o755);
  }
  await fs.mkdir(release, { recursive: true });
  const tarball = path.join(release, `${name}.tgz`);
  await execFileAsync("tar", ["-czf", tarball, "-C", staging, name]);
  await fs.writeFile(`${tarball}.sha256`, `${await sha256(tarball)}  ${name}.tgz\n`);
  if (latest !== undefined) {
    await fs.writeFile(path.join(release, "latest"), `${latest}\n`);
  }
};

/** The version a stub command reports, and where the program that reported it lives. */
const stubReport = async (bin: string): Promise<{ version: string; program: string }> => {
  const report = (await runInstalled(bin)).trim();
  const space = report.indexOf(" ");
  return { version: report.slice(0, space), program: report.slice(space + 1) };
};

/** A PATH that offers every command the current one does except `name`. */
const pathWithout = async (name: string): Promise<string> => {
  const dir = path.join(scratch, `path-without-${name}`);
  await fs.mkdir(dir);
  for (const entry of (process.env.PATH ?? "").split(":")) {
    const files = await fs.readdir(entry).catch(() => [] as Array<string>);
    for (const file of files) {
      if (file !== name) {
        await fs.symlink(path.join(entry, file), path.join(dir, file)).catch(() => undefined);
      }
    }
  }
  return dir;
};

const exists = (file: string): Promise<boolean> =>
  fs.lstat(file).then(
    () => true,
    () => false,
  );

beforeEach(async () => {
  scratch = await fs.mkdtemp(path.join(os.tmpdir(), "nori-install-"));
  home = path.join(scratch, "home");
  binDir = path.join(home, "bin");
  installDir = path.join(home, ".nori-skillsets");
  await fs.mkdir(home);
});
afterEach(async () => {
  await fs.rm(scratch, { recursive: true, force: true });
});

describe("curl | sh installer", { timeout: 30_000 }, () => {
  test("a packaged release installs every command without npm", { timeout: 240_000 }, async () => {
    const release = path.join(scratch, "release");
    const packaged = await collect(
      spawn("/bin/sh", [packager, release], { env: process.env, stdio: "pipe" }),
      undefined,
    );
    expect(packaged.code, packaged.stderr).toBe(0);

    const version = packageVersion();
    expect((await fs.readFile(path.join(release, "latest"), "utf8")).trim()).toBe(version);

    const published = await fs.readFile(path.join(release, "install.sh"), "utf8");
    const result = await pipeToSh(published, installEnv(release, {}));
    expect(result.code, result.stderr).toBe(0);

    for (const bin of ["sks", "nori-skillsets", "nori-skillset"]) {
      expect((await runInstalled(bin, ["--version"])).trim()).toBe(version);
    }
    const help = await runInstalled("sks", ["--help"]);
    const metaSkill = /Editing and release instructions: (\S+)/.exec(help)?.[1] ?? "";
    expect(await exists(metaSkill)).toBe(true);
    expect(await fs.realpath(metaSkill)).toContain(await fs.realpath(installDir));
  });

  test("installs the version named in latest", async () => {
    const release = path.join(scratch, "release");
    await publishStub(release, "1.0.0");
    await publishStub(release, "1.1.0", "1.1.0");

    const result = await install(release);

    expect(result.code, result.stderr).toBe(0);
    expect((await stubReport("sks")).version).toBe("1.1.0");
  });

  test("a pinned version is installed instead of latest", async () => {
    const release = path.join(scratch, "release");
    await publishStub(release, "1.0.0");
    await publishStub(release, "1.1.0", "1.1.0");

    const result = await install(release, { NORI_SKILLSETS_VERSION: "1.0.0" });

    expect(result.code, result.stderr).toBe(0);
    expect((await stubReport("sks")).version).toBe("1.0.0");
  });

  test("installs under ~/.nori-skillsets with commands in ~/.local/bin by default", async () => {
    const release = path.join(scratch, "release");
    await publishStub(release, "1.0.0", "1.0.0");

    const result = await pipeToSh(await fs.readFile(installer, "utf8"), {
      PATH: process.env.PATH,
      HOME: home,
      NORI_SKILLSETS_BASE_URL: `file://${release}`,
    });

    expect(result.code, result.stderr).toBe(0);
    const report = (await runFile(path.join(home, ".local", "bin", "sks"))).trim();
    const [version, program] = [report.slice(0, report.indexOf(" ")), report.split(" ").pop()];
    expect(version).toBe("1.0.0");
    expect(program).toContain(path.join(await fs.realpath(home), ".nori-skillsets"));
  });

  test("upgrading switches the commands but keeps the previous version runnable", async () => {
    const release = path.join(scratch, "release");
    await publishStub(release, "1.0.0", "1.0.0");
    expect((await install(release)).code).toBe(0);
    const { program: previous } = await stubReport("sks");

    await publishStub(release, "1.1.0", "1.1.0");
    const result = await install(release);

    expect(result.code, result.stderr).toBe(0);
    expect((await stubReport("sks")).version).toBe("1.1.0");
    // Clones made by the old version point their Git credential helper into its install.
    const [oldVersion] = (await runFile(previous)).trim().split(" ");
    expect(oldVersion).toBe("1.0.0");
  });

  test("a tarball that does not match its checksum is refused", async () => {
    const release = path.join(scratch, "release");
    await publishStub(release, "1.0.0", "1.0.0");
    await fs.writeFile(
      path.join(release, "nori-skillsets-1.0.0.tgz.sha256"),
      `${"0".repeat(64)}  nori-skillsets-1.0.0.tgz\n`,
    );

    const result = await install(release);

    expect(result.code).not.toBe(0);
    expect(result.stderr).toMatch(/checksum/i);
    expect(await exists(path.join(binDir, "sks"))).toBe(false);
    expect(await exists(installDir)).toBe(false);
  });

  test("an empty published checksum is refused", async () => {
    const release = path.join(scratch, "release");
    await publishStub(release, "1.0.0", "1.0.0");
    await fs.writeFile(path.join(release, "nori-skillsets-1.0.0.tgz.sha256"), "");

    const result = await install(release);

    expect(result.code).not.toBe(0);
    expect(result.stderr).toMatch(/checksum/i);
    expect(await exists(path.join(binDir, "sks"))).toBe(false);
  });

  test("an upgrade to a release without a build leaves the installed version working", async () => {
    const release = path.join(scratch, "release");
    await publishStub(release, "1.0.0", "1.0.0");
    expect((await install(release)).code).toBe(0);
    await publishStub(release, "1.1.0", "1.1.0", { withBuild: false });

    const result = await install(release);

    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain("does not contain a nori-skillsets build");
    expect((await stubReport("sks")).version).toBe("1.0.0");
    expect(await fs.readdir(path.join(installDir, "versions"))).toEqual(["1.0.0"]);
  });

  test("without a base URL override, releases are read from cli.noriskillsets.dev", async () => {
    const offline = path.join(scratch, "offline-bin");
    await fs.mkdir(offline);
    await fs.writeFile(path.join(offline, "curl"), "#!/bin/sh\nexit 7\n", { mode: 0o755 });
    const env = installEnv(path.join(scratch, "unused"), {
      PATH: `${offline}:${process.env.PATH}`,
    });
    delete env.NORI_SKILLSETS_BASE_URL;

    const result = await pipeToSh(await fs.readFile(installer, "utf8"), env);

    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain("https://cli.noriskillsets.dev/latest");
  });

  test("a version that was never published is reported", async () => {
    const release = path.join(scratch, "release");
    await publishStub(release, "1.0.0", "1.0.0");

    const result = await install(release, { NORI_SKILLSETS_VERSION: "9.9.9" });

    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain("9.9.9");
    expect(await exists(path.join(binDir, "sks"))).toBe(false);
  });

  test.each(["..", "1.0.0/../x", "", "<html>"])(
    "a latest of %j is not treated as a version",
    async (latest) => {
      const release = path.join(scratch, "release");
      await publishStub(release, "1.0.0", latest);

      const result = await install(release);

      expect(result.code).not.toBe(0);
      expect(result.stderr).toContain("is not a nori-skillsets version");
      expect(await exists(installDir)).toBe(false);
      expect(await exists(binDir)).toBe(false);
    },
  );

  test("a truncated download installs nothing", async () => {
    const release = path.join(scratch, "release");
    await publishStub(release, "1.0.0", "1.0.0");
    const text = await fs.readFile(installer, "utf8");
    const truncated = text.slice(0, text.trimEnd().lastIndexOf("\n") + 1);

    await pipeToSh(truncated, installEnv(release, {}));

    expect(await exists(installDir)).toBe(false);
    expect(await exists(binDir)).toBe(false);
  });

  test("a Node.js older than 20.10 is refused before anything is installed", async () => {
    const release = path.join(scratch, "release");
    await publishStub(release, "1.0.0", "1.0.0");
    const fakeBin = path.join(scratch, "old-node");
    await fs.mkdir(fakeBin);
    await fs.writeFile(
      path.join(fakeBin, "node"),
      [
        "#!/bin/sh",
        'case "$1" in',
        "  --version|-v) echo v20.9.0 ;;",
        "  *) exit 1 ;;",
        "esac",
        "",
      ].join("\n"),
    );
    await fs.chmod(path.join(fakeBin, "node"), 0o755);

    const result = await install(release, { PATH: `${fakeBin}:${process.env.PATH ?? ""}` });

    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain("20.10");
    expect(await exists(binDir)).toBe(false);
    expect(await exists(installDir)).toBe(false);
  });

  test("a machine without Node.js is refused before anything is installed", async () => {
    const release = path.join(scratch, "release");
    await publishStub(release, "1.0.0", "1.0.0");

    const result = await install(release, { PATH: await pathWithout("node") });

    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain("node was not found");
    expect(await exists(binDir)).toBe(false);
    expect(await exists(installDir)).toBe(false);
  });

  test("tells the user how to reach the commands when the bin directory is not on PATH", async () => {
    const release = path.join(scratch, "release");
    await publishStub(release, "1.0.0", "1.0.0");

    const off = await install(release);
    expect(off.code, off.stderr).toBe(0);
    expect(off.stdout).toContain(`export PATH="${binDir}:$PATH"`);

    const on = await install(release, { PATH: `${binDir}:${process.env.PATH ?? ""}` });
    expect(on.code, on.stderr).toBe(0);
    expect(on.stdout).not.toContain("export PATH=");
    expect((await stubReport("sks")).version).toBe("1.0.0");
  });

  test("warns when another sks earlier on PATH would run instead", async () => {
    const release = path.join(scratch, "release");
    await publishStub(release, "1.0.0", "1.0.0");
    const npmGlobal = path.join(scratch, "npm-global");
    await fs.mkdir(npmGlobal);
    await fs.writeFile(path.join(npmGlobal, "sks"), "#!/bin/sh\necho old\n");
    await fs.chmod(path.join(npmGlobal, "sks"), 0o755);

    const result = await install(release, {
      PATH: `${npmGlobal}:${binDir}:${process.env.PATH ?? ""}`,
    });

    expect(result.code, result.stderr).toBe(0);
    expect(result.stdout + result.stderr).toContain(path.join(npmGlobal, "sks"));
  });
});
