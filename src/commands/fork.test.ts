import fs from "node:fs/promises";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { forkSkillset, type ForkResult } from "./fork.js";
import { skillsetDir, skillsetsDir } from "../core/paths.js";
import { readSkillset } from "../core/skillset.js";
import { writeSkillset } from "../testing/skillsets.js";
import { makeTmpHome, permissionsApply, readdirSorted, type TmpHome } from "../testing/tmpHome.js";

let tmp: TmpHome;

beforeEach(async () => {
  tmp = await makeTmpHome();
});

afterEach(async () => {
  await tmp.cleanup();
});

/** Unwraps a fork, failing the test with the reason it was refused. */
const forked = (result: ForkResult) => {
  if (!result.ok) {
    throw new Error(`expected a fork, got ${result.code}: ${result.message}`);
  }
  return result;
};

/** Unwraps a refusal, failing the test if the fork unexpectedly succeeded. */
const refused = (result: ForkResult) => {
  if (result.ok) {
    throw new Error(`expected a refusal, but ${result.name} was created at ${result.dir}`);
  }
  return result;
};

const manifestOf = async (name: string): Promise<Record<string, unknown>> =>
  JSON.parse(
    await fs.readFile(path.join(skillsetDir(name, tmp.env), "nori.json"), "utf8"),
  ) as Record<string, unknown>;

/**
 * Every entry under a cache entry, as relative path -> what is there.
 *
 * Directories, symlinks and bytes are all recorded, because a copy that silently drops a symlink,
 * an empty directory, or the tail of a non-UTF-8 file is exactly what this verb must not do — and
 * a files-only, text-only reader cannot see any of the three.
 */
const treeOf = async (name: string): Promise<Record<string, string>> => {
  const dir = skillsetDir(name, tmp.env);
  const seen: Record<string, string> = {};
  for (const entry of await fs.readdir(dir, { recursive: true, withFileTypes: true })) {
    const file = path.join(entry.parentPath, entry.name);
    const relative = path.relative(dir, file).split(path.sep).join("/");
    if (entry.isSymbolicLink()) {
      seen[relative] = `symlink -> ${await fs.readlink(file)}`;
    } else if (entry.isDirectory()) {
      seen[relative] = "directory";
    } else {
      seen[relative] = `file ${(await fs.readFile(file)).toString("base64")}`;
    }
  }
  return seen;
};

const isThere = (target: string): Promise<boolean> =>
  fs.access(target).then(
    () => true,
    () => false,
  );

/** A source carrying content in every tree the compiler reads, plus a file none of them do. */
const seedRich = async (name: string, version = "1.0.0"): Promise<void> => {
  await writeSkillset(tmp, name, {
    version,
    instructions: `${name} instructions\n`,
    inlinedSkills: { alpha_skill: { "SKILL.md": "inlined skill\n", "ref/notes.md": "notes\n" } },
    skills: { dep_skill: { version: "1.4.0", files: { "SKILL.md": "dependency skill\n" } } },
    inlinedSubagents: { alpha_agent: "inlined subagent\n" },
    subagents: { dep_agent: { version: "0.3.0", body: "dependency subagent\n" } },
    commands: { review: "review command\n" },
    extraFiles: { "docs/deep/reference.md": "reference\n" },
  });
};

describe("forking a skillset in the cache", () => {
  test("copies every entry the source has, wherever it sits in the tree", async () => {
    await seedRich("alpha");

    const result = forked(await forkSkillset({ source: "alpha", name: "beta" }, tmp.env));

    expect(result.dir).toBe(skillsetDir("beta", tmp.env));
    const source = await treeOf("alpha");
    const fork = await treeOf("beta");
    // The manifest is the one entry that is meant to differ; everything else must match exactly.
    expect(Object.keys(fork)).toContain("nori.json");
    delete source["nori.json"];
    delete fork["nori.json"];
    expect(fork).toEqual(source);
  });

  test("writes a manifest the rest of the tool can read back", async () => {
    await seedRich("alpha", "2.7.3");

    forked(await forkSkillset({ source: "alpha", name: "beta" }, tmp.env));

    const read = await readSkillset("beta", tmp.env);
    expect(read.ok).toBe(true);
  });

  test("names the fork after the new name rather than the source", async () => {
    await writeSkillset(tmp, "alpha", { version: "2.7.3" });

    forked(await forkSkillset({ source: "alpha", name: "beta" }, tmp.env));

    expect(await manifestOf("beta")).toMatchObject({ name: "beta" });
  });

  test("starts the fork's own version series rather than continuing the source's", async () => {
    await writeSkillset(tmp, "alpha", { version: "2.7.3" });

    const result = forked(await forkSkillset({ source: "alpha", name: "beta" }, tmp.env));

    expect(await manifestOf("beta")).toMatchObject({ version: "1.0.0" });
    expect(result.sourceVersion).toBe("2.7.3");
  });

  test("takes the version it was given, for a fork that does continue the series", async () => {
    await writeSkillset(tmp, "alpha", { version: "2.7.3" });

    forked(await forkSkillset({ source: "alpha", name: "beta", version: "2.7.4" }, tmp.env));

    expect(await manifestOf("beta")).toMatchObject({ version: "2.7.4" });
  });

  test("carries the source's own fields through, and adds nothing of its own", async () => {
    await writeSkillset(tmp, "alpha", {
      rawManifest: `${JSON.stringify({
        name: "alpha",
        version: "2.7.3",
        type: "skillset",
        description: "the original",
        license: "MIT",
        keywords: ["one", "two"],
        owner: "jane@corp.com",
        dependencies: { skills: { "dep-skill": "1.4.0" }, subagents: { "dep-agent": "0.3.0" } },
      })}\n`,
    });

    forked(await forkSkillset({ source: "alpha", name: "beta" }, tmp.env));

    // Exact rather than partial: nothing may record where the fork came from, because a pointer
    // with no immutable id behind it goes stale, and v1's inherited provenance is the cautionary
    // tale. An added `forkedFrom` would slip past a partial match.
    expect(await manifestOf("beta")).toEqual({
      name: "beta",
      version: "1.0.0",
      type: "skillset",
      description: "the original",
      license: "MIT",
      keywords: ["one", "two"],
      dependencies: { skills: { "dep-skill": "1.4.0" }, subagents: { "dep-agent": "0.3.0" } },
    });
  });

  test("says that it dropped the source's owner", async () => {
    await writeSkillset(tmp, "alpha", {
      rawManifest: `${JSON.stringify({
        name: "alpha",
        version: "1.0.0",
        type: "skillset",
        owner: "jane@corp.com",
      })}\n`,
    });

    const result = forked(await forkSkillset({ source: "alpha", name: "beta" }, tmp.env));

    expect(result.dropped).toEqual(["owner"]);
  });

  test("reports nothing dropped when the source had no owner to drop", async () => {
    await writeSkillset(tmp, "alpha");

    const result = forked(await forkSkillset({ source: "alpha", name: "beta" }, tmp.env));

    expect(result.dropped).toEqual([]);
  });

  test("leaves the source exactly as it was", async () => {
    await seedRich("alpha", "2.7.3");
    const before = await treeOf("alpha");

    forked(await forkSkillset({ source: "alpha", name: "beta" }, tmp.env));

    expect(await treeOf("alpha")).toEqual(before);
  });

  test("forks a unit that is not a skillset, keeping what it is", async () => {
    await writeSkillset(tmp, "alpha", {
      rawManifest: `${JSON.stringify({ name: "alpha", version: "1.0.0", type: "skill" })}\n`,
    });

    forked(await forkSkillset({ source: "alpha", name: "beta" }, tmp.env));

    expect(await manifestOf("beta")).toMatchObject({ type: "skill" });
  });
});

describe("refusing a fork", () => {
  test("will not overwrite a name already in the cache", async () => {
    await writeSkillset(tmp, "alpha", { instructions: "alpha instructions\n" });
    await writeSkillset(tmp, "beta", { instructions: "beta was here first\n" });
    const before = await treeOf("beta");

    const result = refused(await forkSkillset({ source: "alpha", name: "beta" }, tmp.env));

    expect(result.code).toBe("ALREADY_EXISTS");
    expect(result.usage).toBe(false);
    expect(await treeOf("beta")).toEqual(before);
  });

  test("will not fork a skillset onto itself", async () => {
    await writeSkillset(tmp, "alpha", { instructions: "alpha instructions\n" });
    const before = await treeOf("alpha");

    const result = refused(await forkSkillset({ source: "alpha", name: "alpha" }, tmp.env));

    expect(result.code).toBe("ALREADY_EXISTS");
    expect(await treeOf("alpha")).toEqual(before);
  });

  test("will not overwrite a name taken by a plain file", async () => {
    await writeSkillset(tmp, "alpha");
    const taken = path.join(skillsetsDir(tmp.env), "beta");
    await fs.writeFile(taken, "not a skillset\n", "utf8");

    const result = refused(await forkSkillset({ source: "alpha", name: "beta" }, tmp.env));

    expect(result.code).toBe("ALREADY_EXISTS");
    await expect(fs.readFile(taken, "utf8")).resolves.toBe("not a skillset\n");
  });

  test("reports a source that is not in the cache, suggesting the name it resembles", async () => {
    await writeSkillset(tmp, "alpha");

    const result = refused(await forkSkillset({ source: "alpah", name: "beta" }, tmp.env));

    expect(result.code).toBe("SOURCE_NOT_FOUND");
    expect(result.suggestions).toContain("alpha");
    expect(result.usage).toBe(false);
  });

  test("treats a directory with no manifest as no skillset at all", async () => {
    await fs.mkdir(path.join(skillsetDir("alpha", tmp.env), "inlined-skills"), {
      recursive: true,
    });

    const result = refused(await forkSkillset({ source: "alpha", name: "beta" }, tmp.env));

    expect(result.code).toBe("SOURCE_NOT_FOUND");
  });

  test.each([
    ["an uppercase name", "Beta"],
    ["a name nori reserves", "nori"],
    ["a name carrying a path", "a/b"],
  ])("refuses %s, leaving no directory behind", async (_label, name) => {
    await writeSkillset(tmp, "alpha");

    const result = refused(await forkSkillset({ source: "alpha", name }, tmp.env));

    expect(result.code).toBe("INVALID_NAME");
    expect(result.usage).toBe(true);
    expect(await readdirSorted(skillsetsDir(tmp.env))).toEqual(["alpha"]);
  });

  test("refuses an unusable source name as bad input rather than as a miss", async () => {
    const result = refused(await forkSkillset({ source: "Alpha", name: "beta" }, tmp.env));

    expect(result.code).toBe("INVALID_NAME");
    expect(result.usage).toBe(true);
  });

  test("refuses a source whose manifest cannot be parsed, and says where to fix it", async () => {
    await writeSkillset(tmp, "alpha", { rawManifest: "{ not json\n" });

    const result = refused(await forkSkillset({ source: "alpha", name: "beta" }, tmp.env));

    expect(result.code).toBe("SOURCE_INVALID");
    expect(result.usage).toBe(false);
    expect(result.message).toContain("edit alpha");
    expect(await readdirSorted(skillsetsDir(tmp.env))).toEqual(["alpha"]);
  });

  test("refuses a source whose manifest the schema rejects", async () => {
    await writeSkillset(tmp, "alpha", {
      rawManifest: `${JSON.stringify({ name: "alpha", version: "1.0.0", type: "bogus" })}\n`,
    });

    const result = refused(await forkSkillset({ source: "alpha", name: "beta" }, tmp.env));

    expect(result.code).toBe("SOURCE_INVALID");
    expect(result.message).toContain("edit alpha");
    expect(await readdirSorted(skillsetsDir(tmp.env))).toEqual(["alpha"]);
  });

  test("refuses a source carrying a field the schema does not know", async () => {
    // The schema is strict, so such an entry is already unreadable to every other verb. A fork
    // that preserved the field would be the one place in the tool that accepted it.
    await writeSkillset(tmp, "alpha", {
      rawManifest: `${JSON.stringify({
        name: "alpha",
        version: "1.0.0",
        type: "skillset",
        registryURL: "https://example.invalid",
      })}\n`,
    });

    const result = refused(await forkSkillset({ source: "alpha", name: "beta" }, tmp.env));

    expect(result.code).toBe("SOURCE_INVALID");
  });

  test("refuses a version the fork's own manifest would not be valid with", async () => {
    await writeSkillset(tmp, "alpha");

    const result = refused(
      await forkSkillset({ source: "alpha", name: "beta", version: "^2.0.0" }, tmp.env),
    );

    expect(result.code).toBe("INVALID_MANIFEST");
    expect(result.usage).toBe(false);
    expect(await readdirSorted(skillsetsDir(tmp.env))).toEqual(["alpha"]);
  });

  test.skipIf(!permissionsApply())(
    "removes the half-copied fork when the copy fails part way through",
    async () => {
      await seedRich("alpha");
      const unreadable = path.join(skillsetDir("alpha", tmp.env), "unreadable.md");
      await fs.writeFile(unreadable, "secret\n", "utf8");
      await fs.chmod(unreadable, 0o000);

      await expect(forkSkillset({ source: "alpha", name: "beta" }, tmp.env)).rejects.toThrow();

      // An abandoned directory would make the obvious retry fail with a name the user never chose.
      expect(await isThere(skillsetDir("beta", tmp.env))).toBe(false);
    },
  );
});

describe("copying content nori itself would not compile", () => {
  test("copies a file that is not text, which reading the source as a skillset would drop", async () => {
    await writeSkillset(tmp, "alpha");
    const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff, 0xfe]);
    await fs.writeFile(path.join(skillsetDir("alpha", tmp.env), "logo.png"), bytes);

    forked(await forkSkillset({ source: "alpha", name: "beta" }, tmp.env));

    const copied = await fs.readFile(path.join(skillsetDir("beta", tmp.env), "logo.png"));
    expect(copied.equals(bytes)).toBe(true);
  });

  test("keeps an internal symlink pointing inside the fork rather than back at the source", async () => {
    await writeSkillset(tmp, "alpha", {
      extraFiles: { "shared/notes.md": "shared notes\n" },
    });
    const link = path.join(skillsetDir("alpha", tmp.env), "inlined-skills", "one", "notes.md");
    await fs.mkdir(path.dirname(link), { recursive: true });
    await fs.symlink(path.join("..", "..", "shared", "notes.md"), link);

    forked(await forkSkillset({ source: "alpha", name: "beta" }, tmp.env));

    const copiedLink = path.join(skillsetDir("beta", tmp.env), "inlined-skills", "one", "notes.md");
    expect(await fs.readlink(copiedLink)).toBe(path.join("..", "..", "shared", "notes.md"));
    expect(await fs.realpath(copiedLink)).toBe(
      await fs.realpath(path.join(skillsetDir("beta", tmp.env), "shared", "notes.md")),
    );
  });
});
