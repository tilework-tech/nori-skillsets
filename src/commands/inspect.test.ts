import { applyTestStack } from "../testing/repositorySkillsets.js";
import { makeRepositoryHome as makeTmpHome } from "../testing/repositorySkillsets.js";
import fs from "node:fs/promises";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { explainPath, statusOf, type ExplainResult, type StatusResult } from "./inspect.js";
import { compiledManifestPath, compiledStateDir } from "../core/paths.js";
import { writeRepositorySkillset as writeSkillset } from "../testing/repositorySkillsets.js";
import { makeTmpProject, type TmpHome, type TmpProject } from "../testing/tmpHome.js";

let tmp: TmpHome;
let project: TmpProject;

beforeEach(async () => {
  tmp = await makeTmpHome();
  project = await makeTmpProject();
});

afterEach(async () => {
  await tmp.cleanup();
  await project.cleanup();
});

/** Unwraps a status, failing the test with the reason it was refused. */
const status = (result: StatusResult) => {
  if (!result.ok) {
    throw new Error(`expected a status, got ${result.code}: ${result.message}`);
  }
  return result;
};

/** Unwraps an explanation, failing the test with the reason it was refused. */
const explained = (result: ExplainResult) => {
  if (!result.ok) {
    throw new Error(`expected an explanation, got ${result.code}: ${result.message}`);
  }
  return result;
};

/** A skillset in the backing checkout whose only content is one skill and one line of instructions. */
const seed = async (name: string): Promise<void> => {
  await writeSkillset(tmp, name, {
    instructions: `${name} instructions\n`,
    skills: { [name]: { files: { "SKILL.md": `${name} skill\n` } } },
  });
};

/** Compiles a stack into the project, failing the test if it could not be applied. */
const compileInto = async (...names: Array<string>): Promise<void> => {
  for (const name of names) {
    await seed(name);
  }
  const result = await applyTestStack({ local: true, root: project.root, names }, tmp.env);
  if (!result.ok) {
    throw new Error(`expected a compile, got ${result.code}: ${result.message}`);
  }
};

const projectPath = (relative: string): string => path.join(project.root, relative);

/** Every file in the project and its contents, so a read-only claim can be checked outright. */
const snapshot = async (): Promise<Record<string, string>> => {
  const seen: Record<string, string> = {};
  for (const entry of await fs.readdir(project.root, { recursive: true, withFileTypes: true })) {
    const file = path.join(entry.parentPath, entry.name);
    if (entry.isFile()) {
      seen[path.relative(project.root, file)] = await fs.readFile(file, "utf8");
    }
  }
  return seen;
};

const stateOf = (result: ReturnType<typeof status>, relative: string, layer?: string) =>
  result.entries.find(
    (entry) => entry.path === relative && (layer === undefined || entry.layer === layer),
  )?.state;

describe("asking what is compiled in a folder", () => {
  test("reports the stack in compile order, and the targets it was compiled for", async () => {
    // Named in reverse alphabetical order deliberately: a status that sorted the stack would give
    // the same answer as one that preserved it, and layer order is what decides who wins.
    await compileInto("beta", "alpha");

    const result = status(await statusOf({ root: project.root }));

    expect(result.compiled).toBe(true);
    expect(result.layers.map((layer) => layer.name)).toEqual(["beta", "alpha"]);
    expect(result.agents).toEqual(["claude"]);
  });

  test("reports every compiled path as unchanged when nobody has touched anything", async () => {
    await compileInto("alpha");

    const result = status(await statusOf({ root: project.root }));

    expect(stateOf(result, ".claude/skills/alpha/SKILL.md")).toBe("unchanged");
    expect(stateOf(result, "CLAUDE.md", "alpha")).toBe("unchanged");
    expect(result.counts.edited).toBe(0);
  });

  test("says nothing is compiled in a folder nobody has compiled into", async () => {
    const result = status(await statusOf({ root: project.root }));

    expect(result.compiled).toBe(false);
    expect(result.entries).toEqual([]);
  });

  test("writes nothing in a folder nobody has compiled into", async () => {
    // A read-only verb that creates state turns "never compiled here" into "an empty stack was
    // chosen", which is the answer `layer` with no arguments depends on.
    await statusOf({ root: project.root });

    await expect(fs.stat(compiledStateDir(project.root))).rejects.toThrow();
  });

  test("changes not one byte of a folder that has been compiled into", async () => {
    await compileInto("alpha");
    const before = await snapshot();

    await statusOf({ root: project.root });

    expect(await snapshot()).toEqual(before);
  });

  test("fails with the manifest's own reason when the record cannot be read", async () => {
    await compileInto("alpha");
    await fs.writeFile(compiledManifestPath(project.root), "{ not json", "utf8");

    const result = await statusOf({ root: project.root });

    expect(result.ok).toBe(false);
    expect(result.ok ? undefined : result.code).toBe("MANIFEST_UNPARSEABLE");
  });
});

describe("a compiled file somebody has edited", () => {
  test("is the only one reported as edited", async () => {
    await compileInto("alpha", "beta");
    await fs.writeFile(projectPath(".claude/skills/alpha/SKILL.md"), "my own words\n", "utf8");

    const result = status(await statusOf({ root: project.root }));

    expect(stateOf(result, ".claude/skills/alpha/SKILL.md")).toBe("edited");
    expect(stateOf(result, ".claude/skills/beta/SKILL.md")).toBe("unchanged");
    expect(result.counts.edited).toBe(1);
  });

  test("is the same file the next compile refuses to overwrite", async () => {
    // The whole value of this verb is that it answers for what the compiler will actually do. An
    // answer computed by a second, independently drifting rule would be worse than no answer.
    await compileInto("alpha");
    await fs.writeFile(projectPath(".claude/skills/alpha/SKILL.md"), "my own words\n", "utf8");

    const said = status(await statusOf({ root: project.root }));
    const compile = await applyTestStack(
      { local: true, root: project.root, names: undefined },
      tmp.env,
    );

    expect(stateOf(said, ".claude/skills/alpha/SKILL.md")).toBe("edited");
    expect(compile.ok ? compile.refusals.map((one) => one.path) : []).toContain(
      ".claude/skills/alpha/SKILL.md",
    );
  });

  test("does not implicate the other layer's block in the same file", async () => {
    // Spec §6.4 hashes each managed block independently, which is what buys the precise answer
    // "the block for alpha was edited" rather than "CLAUDE.md was edited".
    await compileInto("alpha", "beta");
    const instructions = await fs.readFile(projectPath("CLAUDE.md"), "utf8");
    await fs.writeFile(
      projectPath("CLAUDE.md"),
      instructions.replace("alpha instructions", "alpha instructions, amended"),
      "utf8",
    );

    const result = status(await statusOf({ root: project.root }));

    expect(stateOf(result, "CLAUDE.md", "alpha")).toBe("edited");
    expect(stateOf(result, "CLAUDE.md", "beta")).toBe("unchanged");
  });

  test("reports an edit that only changed line endings as no edit at all", async () => {
    // `core.autocrlf` and a Windows checkout both rewrite files nobody touched.
    await compileInto("alpha");
    const skill = projectPath(".claude/skills/alpha/SKILL.md");
    await fs.writeFile(skill, (await fs.readFile(skill, "utf8")).replace(/\n/g, "\r\n"), "utf8");

    const result = status(await statusOf({ root: project.root }));

    expect(stateOf(result, ".claude/skills/alpha/SKILL.md")).toBe("unchanged");
  });
});

describe("compiled output that is no longer there", () => {
  test("is reported as missing when the file was deleted", async () => {
    await compileInto("alpha");
    await fs.rm(projectPath(".claude/skills/alpha/SKILL.md"));

    const result = status(await statusOf({ root: project.root }));

    expect(stateOf(result, ".claude/skills/alpha/SKILL.md")).toBe("missing");
  });

  test("is reported as missing when a block was taken out of a shared file", async () => {
    await compileInto("alpha");
    await fs.writeFile(projectPath("CLAUDE.md"), "just my own notes\n", "utf8");

    const result = status(await statusOf({ root: project.root }));

    expect(stateOf(result, "CLAUDE.md", "alpha")).toBe("missing");
  });
});

describe("things in the way of the next compile", () => {
  test("a managed block nori-skillsets has no record of is reported without an owner", async () => {
    // The manifest is gitignored and CLAUDE.md is not, so a colleague cloning the repository has
    // every block and no claim for any of them. This is the state that must never read as clean.
    await compileInto("alpha");
    const instructions = await fs.readFile(projectPath("CLAUDE.md"), "utf8");
    await fs.writeFile(
      projectPath("CLAUDE.md"),
      `${instructions}<!-- BEGIN NORI MANAGED BLOCK: ghost -->\nleftover\n<!-- END NORI MANAGED BLOCK: ghost -->\n`,
      "utf8",
    );

    const result = status(await statusOf({ root: project.root }));

    const ghost = result.entries.find((entry) => entry.block === "ghost");
    expect(ghost?.state).toBe("unmanaged");
    expect(ghost?.layer).toBeUndefined();
  });

  test("a compiled path that has become a directory is reported as unreadable", async () => {
    await compileInto("alpha");
    const skill = projectPath(".claude/skills/alpha/SKILL.md");
    await fs.rm(skill);
    await fs.mkdir(skill);

    const result = status(await statusOf({ root: project.root }));

    expect(stateOf(result, ".claude/skills/alpha/SKILL.md")).toBe("unreadable");
  });

  test("prose the user put between two blocks is reported, because the next compile refuses it", async () => {
    await compileInto("alpha", "beta");
    const instructions = await fs.readFile(projectPath("CLAUDE.md"), "utf8");
    await fs.writeFile(
      projectPath("CLAUDE.md"),
      instructions.replace(
        "<!-- BEGIN NORI MANAGED BLOCK: beta -->",
        "a sentence of my own\n<!-- BEGIN NORI MANAGED BLOCK: beta -->",
      ),
      "utf8",
    );

    const said = status(await statusOf({ root: project.root }));
    const compile = await applyTestStack(
      { local: true, root: project.root, names: undefined },
      tmp.env,
    );

    expect(stateOf(said, "CLAUDE.md", "alpha")).toBe("unreadable");
    expect(compile.ok ? compile.refusals.map((one) => one.path) : []).toContain("CLAUDE.md");
  });
});

describe("what status leaves out", () => {
  test("says nothing about a skill the user wrote by hand", async () => {
    // Reporting stray files means walking every target directory, which this verb deliberately does
    // not do. Only a *block* in a file it already had to open is reported without a claim.
    await compileInto("alpha");
    await fs.mkdir(projectPath(".claude/skills/mine"), { recursive: true });
    await fs.writeFile(projectPath(".claude/skills/mine/SKILL.md"), "mine\n", "utf8");

    const result = status(await statusOf({ root: project.root }));

    expect(result.entries.map((entry) => entry.path)).not.toContain(".claude/skills/mine/SKILL.md");
  });
});

describe("the block nori-skillsets puts in .gitignore", () => {
  test("is reported like any other thing nori-skillsets wrote, despite its different comment style", async () => {
    // `.gitignore` takes `#` sentinels where an instruction file takes HTML comments, and a reader
    // that assumed one style would report a healthy block as missing.
    await fs.mkdir(projectPath(".git"));
    await compileInto("alpha");

    const said = status(await statusOf({ root: project.root }));
    const owner = explained(await explainPath({ root: project.root, target: ".gitignore" }));

    expect(stateOf(said, ".gitignore")).toBe("unchanged");
    expect(owner.owners.map((one) => one.block)).toEqual(["compiled-output"]);
  });

  test("is reported as edited when somebody changes what it ignores", async () => {
    await fs.mkdir(projectPath(".git"));
    await compileInto("alpha");
    const ignored = await fs.readFile(projectPath(".gitignore"), "utf8");
    await fs.writeFile(
      projectPath(".gitignore"),
      ignored.replace("/.claude/skills/alpha/SKILL.md", "/.claude/"),
      "utf8",
    );

    const result = status(await statusOf({ root: project.root }));

    expect(stateOf(result, ".gitignore")).toBe("edited");
  });
});

describe("asking which layer owns a file", () => {
  test("names the layer that wrote it, and the version it was at", async () => {
    await compileInto("alpha");

    const result = explained(
      await explainPath({ root: project.root, target: ".claude/skills/alpha/SKILL.md" }),
    );

    expect(result.owners.map((owner) => owner.layer)).toEqual(["alpha"]);
    expect(result.owners[0]?.version).toBe("1.0.0");
  });

  test("names every layer holding a block in a shared file, earliest first", async () => {
    // A single comma-joined line is what `dpkg -S` does for a file several packages own, and it is
    // unreadable the moment there is more than one. Compiled in reverse alphabetical order, so an
    // answer that sorted the owners would be a different answer from one that kept stack order.
    await compileInto("beta", "alpha");

    const result = explained(await explainPath({ root: project.root, target: "CLAUDE.md" }));

    expect(result.owners.map((owner) => owner.layer)).toEqual(["beta", "alpha"]);
    expect(result.owners.map((owner) => owner.block)).toEqual(["beta", "alpha"]);
  });

  test("reports the state of what it owns, not just who owns it", async () => {
    await compileInto("alpha");
    await fs.writeFile(projectPath(".claude/skills/alpha/SKILL.md"), "my own words\n", "utf8");

    const result = explained(
      await explainPath({ root: project.root, target: ".claude/skills/alpha/SKILL.md" }),
    );

    expect(result.owners[0]?.state).toBe("edited");
  });

  test("tells a file nori-skillsets did not write apart from one that is not there", async () => {
    // `dpkg -S` gives the same message and the same exit status for both, so a caller deciding
    // whether it may create the file cannot use the answer.
    await compileInto("alpha");
    await fs.writeFile(projectPath("README.md"), "mine\n", "utf8");

    const present = explained(await explainPath({ root: project.root, target: "README.md" }));
    const absent = explained(await explainPath({ root: project.root, target: "nowhere.md" }));

    expect(present.owners).toEqual([]);
    expect(present.exists).toBe(true);
    expect(absent.owners).toEqual([]);
    expect(absent.exists).toBe(false);
  });

  test("answers the same for an absolute path as for a relative one", async () => {
    await compileInto("alpha");

    const relative = explained(
      await explainPath({ root: project.root, target: ".claude/skills/alpha/SKILL.md" }),
    );
    const absolute = explained(
      await explainPath({
        root: project.root,
        target: projectPath(".claude/skills/alpha/SKILL.md"),
      }),
    );

    expect(absolute.owners.map((owner) => owner.layer)).toEqual(["alpha"]);
    expect(absolute.owners).toEqual(relative.owners);
    expect(absolute.path).toBe(relative.path);
  });

  test("refuses to answer about a file outside the project", async () => {
    await compileInto("alpha");

    const result = await explainPath({ root: project.root, target: "../elsewhere/SKILL.md" });

    expect(result.ok).toBe(false);
    expect(result.ok ? undefined : result.code).toBe("PATH_ESCAPES_PROJECT");
  });
});

describe("accounting for the meta-skill nori-skillsets itself contributes", () => {
  const META = ".claude/skills/nori-skillsets/SKILL.md";

  test("status accounts for it the way it accounts for a skill a layer supplied", async () => {
    await compileInto("alpha");

    const result = status(await statusOf({ root: project.root }));

    expect(stateOf(result, META)).toBe("unchanged");
  });

  test("explain names the CLI itself as the owner, not one of the user's layers", async () => {
    // `nori` is the only place that name reaches a reader, so this is what tells somebody staring
    // at an unfamiliar skill where it came from and that no layer of theirs is responsible.
    await compileInto("alpha");

    const result = explained(await explainPath({ root: project.root, target: META }));

    expect(result.exists).toBe(true);
    expect(result.owners.map((owner) => owner.layer)).toEqual(["nori"]);
  });
});
