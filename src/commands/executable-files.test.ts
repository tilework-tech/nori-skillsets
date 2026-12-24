import fs from "node:fs/promises";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import {
  makeGitRepository,
  releaseGitUnit,
  tagRelease,
  writeGitUnit,
  type GitRepository,
} from "../testing/gitRepository.js";
import { runCli } from "../testing/runCli.js";
import { makeTmpHome, makeTmpProject, type TmpHome, type TmpProject } from "../testing/tmpHome.js";

const TARGETS = [
  { agent: "claude", skills: ".claude/skills" },
  { agent: "cursor", skills: ".cursor/skills" },
  { agent: "codex", skills: ".agents/skills" },
] as const;

const SCRIPT = "#!/bin/sh\necho {{skills_dir}}\n";
/** Not valid UTF-8, as a compiled helper program would be. */
const PROGRAM = Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0xff, 0xfe, 0x00, 0x0d, 0x0a]);

let repo: GitRepository;
let project: TmpProject;
let home: TmpHome;
beforeEach(async () => {
  repo = await makeGitRepository();
  project = await makeTmpProject();
  home = await makeTmpHome();
});
afterEach(async () => {
  await Promise.all([repo.cleanup(), project.cleanup(), home.cleanup()]);
});

const agentFlags = TARGETS.flatMap(({ agent }) => ["--agent", agent]);
const succeed = async (args: string[]) => {
  const result = await runCli(
    [...args, "--json"],
    { ...repo.env, ...home.env, PATH: process.env.PATH },
    project.root,
  );
  expect(result.exitCode, result.stdout + result.stderr).toBe(0);
  return JSON.parse(result.stdout).data as {
    written: string[];
    unchanged: string[];
    refusals: Array<{ path: string; code: string }>;
  };
};
const select = () => succeed(["config", "set", "repository", "--value", repo.root]);
const at = (relative: string) => path.join(project.root, relative);
const modeOf = async (relative: string) => (await fs.stat(at(relative))).mode & 0o7777;
const isExecutable = async (relative: string) => ((await modeOf(relative)) & 0o111) !== 0;
const setGitMode = (bit: "+x" | "-x", ...files: string[]) =>
  repo.git("update-index", `--chmod=${bit}`, "--", ...files);

const SKILL = "skillsets/alpha/skills/deploy";
const INSTALLED = ".claude/skills/deploy";

/**
 * Releases `skillsets/alpha`, whose `deploy` skill ships an executable script and program beside a
 * script that Git does not record as executable. The modes are set in Git alone.
 */
const releaseAlpha = async (version = "1.0.0", options: { executable?: boolean } = {}) => {
  await writeGitUnit(repo, "skillsets/alpha", version, { contents: "alpha\n" });
  await repo.write(`${SKILL}/SKILL.md`, "Run ./run.sh\n");
  await repo.write(`${SKILL}/run.sh`, SCRIPT);
  await repo.write(`${SKILL}/plain.sh`, SCRIPT);
  await fs.writeFile(path.join(repo.root, `${SKILL}/helper`), PROGRAM);
  await repo.git("config", "core.fileMode", "false");
  await repo.git("add", "--all");
  await setGitMode(
    options.executable === false ? "-x" : "+x",
    `${SKILL}/run.sh`,
    `${SKILL}/helper`,
  );
  await repo.commit();
  await tagRelease(repo, "skillsets/alpha", version);
};

describe("files a release's Git tree marks executable", () => {
  test("install executable for every target, and nothing else does", async () => {
    await writeGitUnit(repo, "skillsets/alpha", "1.0.0");
    await repo.write("skillsets/alpha/commands/go.md", "go\n");
    await writeGitUnit(repo, "skills/shared", "1.0.0");
    await repo.write("skills/shared/tool.py", "print(1)\n");
    await repo.write("skills/shared/looks-like-a-script.sh", SCRIPT);
    await repo.git("config", "core.fileMode", "false");
    await repo.git("add", "--all");
    await setGitMode("+x", "skills/shared/tool.py", "skillsets/alpha/commands/go.md");
    await repo.commit();
    await tagRelease(repo, "skillsets/alpha", "1.0.0", ["skills/shared"]);
    await select();

    await succeed(["layer", "alpha", ...agentFlags]);

    for (const { skills } of TARGETS) {
      const plain = await modeOf(`${skills}/shared/looks-like-a-script.sh`);
      expect(plain & 0o111).toBe(0);
      expect(await isExecutable(`${skills}/shared/SKILL.md`)).toBe(false);
      // Whoever may read it may run it: no wider access and no setuid, setgid or sticky bit.
      expect(await modeOf(`${skills}/shared/tool.py`)).toBe(plain | ((plain & 0o444) >> 2));
    }
    expect(await isExecutable(".claude/commands/go.md")).toBe(false);
  });

  test("keep their contents: scripts are expanded, programs are byte for byte", async () => {
    await releaseAlpha();
    await select();

    await succeed(["layer", "alpha", ...agentFlags]);

    for (const { skills } of TARGETS) {
      expect(await isExecutable(`${skills}/deploy/run.sh`)).toBe(true);
      expect(await isExecutable(`${skills}/deploy/helper`)).toBe(true);
      expect(await isExecutable(`${skills}/deploy/plain.sh`)).toBe(false);
      expect(await fs.readFile(at(`${skills}/deploy/run.sh`), "utf8")).toBe(
        `#!/bin/sh\necho ${at(skills)}\n`,
      );
      expect(await fs.readFile(at(`${skills}/deploy/helper`))).toEqual(PROGRAM);
    }
  });

  test("become executable on refresh when they were installed without the bit", async () => {
    await releaseAlpha();
    await select();
    await succeed(["layer", "alpha", "--agent", "claude"]);
    await fs.chmod(at(`${INSTALLED}/run.sh`), 0o644);

    const refreshed = await succeed(["layer"]);

    expect(await isExecutable(`${INSTALLED}/run.sh`)).toBe(true);
    expect(refreshed.written).toEqual([`${INSTALLED}/run.sh`]);
    expect((await succeed(["layer"])).written).toEqual([]);
  });

  test("follow a later release that changes only the bit, in both directions", async () => {
    await releaseAlpha("1.0.0", { executable: false });
    await select();
    await succeed(["layer", "alpha", "--agent", "claude"]);
    expect(await isExecutable(`${INSTALLED}/run.sh`)).toBe(false);

    await releaseAlpha("1.1.0");
    await succeed(["layer"]);
    expect(await isExecutable(`${INSTALLED}/run.sh`)).toBe(true);

    await releaseAlpha("1.2.0", { executable: false });
    await succeed(["layer"]);
    expect(await isExecutable(`${INSTALLED}/run.sh`)).toBe(false);
    expect(await isExecutable(`${INSTALLED}/helper`)).toBe(false);
  });

  test("are left alone, mode included, once somebody has edited them", async () => {
    await releaseAlpha();
    await select();
    await succeed(["layer", "alpha", "--agent", "claude"]);
    await fs.writeFile(at(`${INSTALLED}/run.sh`), "mine\n");
    await fs.chmod(at(`${INSTALLED}/run.sh`), 0o644);

    const refreshed = await succeed(["layer"]);

    expect(refreshed.refusals).toEqual([
      expect.objectContaining({ path: `${INSTALLED}/run.sh`, code: "PATH_MODIFIED" }),
    ]);
    expect(await isExecutable(`${INSTALLED}/run.sh`)).toBe(false);
  });

  test("stay executable when another layer is removed offline", async () => {
    await releaseAlpha();
    await releaseGitUnit(repo, "skillsets/beta");
    await select();
    await succeed(["layer", "alpha", "--agent", "claude"]);
    await succeed(["layer", "beta"]);
    await fs.rm(repo.root, { recursive: true, force: true });
    await fs.rm(at(INSTALLED), { recursive: true });

    await succeed(["unlayer", "beta"]);

    expect(await isExecutable(`${INSTALLED}/run.sh`)).toBe(true);
    expect(await isExecutable(`${INSTALLED}/plain.sh`)).toBe(false);
  });
});

describe("a layer pinned to an exact release", () => {
  test("keeps that release's executable bits when a later release changes them", async () => {
    await releaseAlpha("1.0.0");
    await releaseAlpha("1.1.0", { executable: false });
    await select();

    await succeed(["layer", "alpha@1.0.0", "--agent", "claude"]);
    expect(await isExecutable(`${INSTALLED}/run.sh`)).toBe(true);
    expect(await isExecutable(`${INSTALLED}/helper`)).toBe(true);
    expect(await isExecutable(`${INSTALLED}/plain.sh`)).toBe(false);

    expect((await succeed(["layer"])).written).toEqual([]);
    expect(await isExecutable(`${INSTALLED}/run.sh`)).toBe(true);
  });

  test("follows the bits of the release it is moved to, and of the latest once unpinned", async () => {
    await releaseAlpha("1.0.0", { executable: false });
    await releaseAlpha("1.1.0");
    await releaseAlpha("1.2.0", { executable: false });
    await select();
    await succeed(["layer", "alpha@1.0.0", "--agent", "claude"]);
    expect(await isExecutable(`${INSTALLED}/run.sh`)).toBe(false);

    await succeed(["layer", "alpha@1.1.0"]);
    expect(await isExecutable(`${INSTALLED}/run.sh`)).toBe(true);

    await succeed(["unlayer", "alpha"]);
    await succeed(["layer", "alpha", "--agent", "claude"]);
    expect(await isExecutable(`${INSTALLED}/run.sh`)).toBe(false);
  });

  test("keeps both its release and its executable bits when another layer is removed offline", async () => {
    await releaseAlpha("1.0.0");
    await releaseAlpha("1.1.0", { executable: false });
    await releaseGitUnit(repo, "skillsets/beta");
    await select();
    await succeed(["layer", "alpha@1.0.0", "--agent", "claude"]);
    await succeed(["layer", "beta"]);
    await fs.rename(repo.root, `${repo.root}-offline`);
    await fs.rm(at(INSTALLED), { recursive: true });

    await succeed(["unlayer", "beta"]);
    expect(await isExecutable(`${INSTALLED}/run.sh`)).toBe(true);

    await fs.rename(`${repo.root}-offline`, repo.root);
    expect((await succeed(["layer"])).written).toEqual([]);
    expect(await isExecutable(`${INSTALLED}/run.sh`)).toBe(true);
  });
});

test("a file somebody made executable themselves stays so across a refresh", async () => {
  await releaseAlpha();
  await select();
  await succeed(["layer", "alpha", "--agent", "claude"]);
  await fs.chmod(at(`${INSTALLED}/plain.sh`), 0o755);

  await succeed(["layer"]);

  expect(await isExecutable(`${INSTALLED}/plain.sh`)).toBe(true);
});

test("a local preview uses the modes staged in Git, as the next release would", async () => {
  await releaseAlpha();
  await fs.chmod(path.join(repo.root, `${SKILL}/plain.sh`), 0o755);
  await repo.write(`${SKILL}/untracked.sh`, SCRIPT);
  await fs.chmod(path.join(repo.root, `${SKILL}/untracked.sh`), 0o755);
  await select();

  await succeed(["layer", "alpha", "--agent", "claude", "--local"]);

  expect(await isExecutable(`${INSTALLED}/run.sh`)).toBe(true);
  expect(await isExecutable(`${INSTALLED}/plain.sh`)).toBe(false);
  expect(await isExecutable(`${INSTALLED}/untracked.sh`)).toBe(false);
});

test("a text-only project with executables stays readable by the previous client version", async () => {
  await writeGitUnit(repo, "skillsets/alpha");
  await repo.write(`${SKILL}/SKILL.md`, "Run ./run.sh\n");
  await repo.write(`${SKILL}/run.sh`, SCRIPT);
  await repo.git("add", "--all");
  await setGitMode("+x", `${SKILL}/run.sh`);
  await repo.git("commit", "-m", "alpha");
  await tagRelease(repo, "skillsets/alpha", "1.0.0");
  await select();
  await succeed(["layer", "alpha", "--agent", "claude"]);

  const manifest = JSON.parse(await fs.readFile(at(".nori/manifest.json"), "utf8")) as {
    manifestVersion: number;
    files: Array<Record<string, unknown>>;
  };

  expect(await isExecutable(`${INSTALLED}/run.sh`)).toBe(true);
  // Earlier clients refuse a newer version, and refuse a file record with a field they do not know.
  expect(manifest.manifestVersion).toBe(3);
  const known = ["path", "sha256", "layer", "block", "style", "mergeKey", "binary"];
  expect(
    manifest.files.flatMap((file) => Object.keys(file)).filter((key) => !known.includes(key)),
  ).toEqual([]);
});
