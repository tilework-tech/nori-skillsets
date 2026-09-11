import fs from "node:fs/promises";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import {
  makeGitRepository,
  releaseGitUnit,
  writeGitUnit,
  type GitRepository,
} from "../testing/gitRepository.js";
import { prepareSources } from "./gitSource.js";

let repo: GitRepository;
beforeEach(async () => {
  repo = await makeGitRepository();
});
afterEach(async () => {
  await repo.cleanup();
});
const published = () => prepareSources({ repository: repo.root, names: ["team"] }, repo.env);

describe("published Git sources", () => {
  test("selects highest stable version despite newer prereleases and tag creation order", async () => {
    await releaseGitUnit(repo, "skillsets/team", "2.0.0");
    await releaseGitUnit(repo, "skillsets/team", "3.0.0-beta.2");
    await releaseGitUnit(repo, "skillsets/team", "1.9.0");
    const result = await published();
    expect(result.layers[0]?.instructions).toContain("team 2.0.0");
    expect(result.identities[0]).toMatchObject({ version: "2.0.0", mode: "published" });
  });

  test("selects highest prerelease only when no stable release exists", async () => {
    await releaseGitUnit(repo, "skillsets/team", "2.0.0-beta.10");
    await releaseGitUnit(repo, "skillsets/team", "2.0.0-beta.2");
    expect((await published()).layers[0]?.instructions).toContain("beta.10");
  });

  test("reads annotated release tags", async () => {
    await writeGitUnit(repo, "skillsets/team");
    const sha = await repo.commit();
    await repo.git("tag", "-a", "skillsets/team@1.0.0", "-m", "release");
    expect((await published()).identities[0]?.sha).toBe(sha);
  });

  test("does not silently fall back when the highest release is malformed", async () => {
    await releaseGitUnit(repo, "skillsets/team");
    await repo.write("skillsets/team/nori.json", "{broken");
    await repo.commit();
    await repo.git("tag", "skillsets/team@2.0.0");
    await expect(published()).rejects.toThrow(/manifest|nori.json|invalid|parse/i);
  });

  test("requires a published tag even if authored content exists", async () => {
    await writeGitUnit(repo, "skillsets/team");
    await repo.commit();
    await expect(published()).rejects.toThrow(/release|tag|published/i);
  });

  test("keeps dependency source and supporting files at the locked historical commit", async () => {
    await repo.write("skills/review/reference.md", "old supporting content");
    const sha = await releaseGitUnit(repo, "skills/review");
    await releaseGitUnit(repo, "skillsets/team", "1.0.0", {
      dependencies: { skills: { review: "1.0.0" } },
      resolved: { "skills/review": { version: "1.0.0", sha } },
    });
    await repo.write("skills/review/reference.md", "new supporting content");
    await releaseGitUnit(repo, "skills/review", "2.0.0");
    const source = (await published()).layers[0];
    expect(source?.skills.find((unit) => unit.name === "review")?.files).toContainEqual({
      relative: "reference.md",
      contents: "old supporting content",
    });
    expect(source?.skills.find((unit) => unit.name === "review")?.version).toBe("1.0.0");
  });

  test("materializes a complete pinned transitive closure", async () => {
    const base = await releaseGitUnit(repo, "skills/base");
    const review = await releaseGitUnit(repo, "skills/review", "1.0.0", {
      dependencies: { skills: { base: "1.0.0" } },
      resolved: { "skills/base": { version: "1.0.0", sha: base } },
    });
    await releaseGitUnit(repo, "skillsets/team", "1.0.0", {
      dependencies: { skills: { review: "1.0.0" } },
      resolved: {
        "skills/base": { version: "1.0.0", sha: base },
        "skills/review": { version: "1.0.0", sha: review },
      },
    });
    expect((await published()).layers[0]?.skills.map((unit) => unit.name).sort()).toEqual([
      "base",
      "review",
    ]);
  });

  test.each([
    "missing",
    "extraneous",
    "floor",
    "absent-object",
    "wrong-version",
    "wrong-unit",
    "incomplete-transitive",
  ])("rejects a %s dependency lock", async (fault) => {
    const base = await releaseGitUnit(repo, "skills/base");
    const sha = await releaseGitUnit(
      repo,
      "skills/review",
      "1.0.0",
      fault === "incomplete-transitive"
        ? {
            dependencies: { skills: { base: "1.0.0" } },
            resolved: { "skills/base": { version: "1.0.0", sha: base } },
          }
        : {},
    );
    const resolved: Record<string, { version: string; sha: string }> =
      fault === "missing"
        ? {}
        : {
            "skills/review": {
              version: fault === "wrong-version" ? "9.0.0" : "1.0.0",
              sha: fault === "absent-object" ? "1".repeat(40) : fault === "wrong-unit" ? base : sha,
            },
          };
    if (fault === "extraneous") resolved["skills/base"] = { version: "1.0.0", sha: base };
    await releaseGitUnit(repo, "skillsets/team", "1.0.0", {
      dependencies: { skills: { review: fault === "floor" ? "2.0.0" : "1.0.0" } },
      resolved,
    });
    await expect(published()).rejects.toThrow(
      /lock|dependency|resolved|commit|version|closure|object|unit/i,
    );
  });

  test.each(["missing", "malformed", "identity", "version", "format"])(
    "rejects %s root lock",
    async (fault) => {
      await writeGitUnit(repo, "skillsets/team");
      if (fault === "missing") await fs.rm(path.join(repo.root, "skillsets/team/nori.lock"));
      else
        await repo.write(
          "skillsets/team/nori.lock",
          fault === "malformed"
            ? "["
            : JSON.stringify({
                lockfileVersion: fault === "format" ? 99 : 1,
                unit: fault === "identity" ? "skillsets/other" : "skillsets/team",
                version: fault === "version" ? "9.0.0" : "1.0.0",
                resolved: {},
              }),
        );
      await repo.commit();
      await repo.git("tag", "skillsets/team@1.0.0");
      await expect(published()).rejects.toThrow(/lock|version|identity|format|parse/i);
    },
  );

  test.each([
    { name: "wrong", type: "skillset", version: "1.0.0" },
    { name: "team", type: "skill", version: "1.0.0" },
    { name: "team", type: "skillset", version: "2.0.0" },
  ])("rejects inconsistent tagged manifest %j", async (manifest) => {
    await writeGitUnit(repo, "skillsets/team");
    await repo.write("skillsets/team/nori.json", JSON.stringify(manifest));
    await repo.commit();
    await repo.git("tag", "skillsets/team@1.0.0");
    await expect(published()).rejects.toThrow(/identity|name|type|version|manifest/i);
  });

  test("failed remote fetch preserves branch and authored edits instead of using stale tags", async () => {
    await releaseGitUnit(repo, "skillsets/team");
    await repo.git("checkout", "-b", "editing");
    await repo.write("skillsets/team/AGENTS.md", "uncommitted edit");
    await repo.git("remote", "add", "origin", path.join(repo.root, "missing-remote"));
    await expect(published()).rejects.toThrow(/fetch|remote|repository/i);
    expect(await repo.git("branch", "--show-current")).toBe("editing");
    expect(await fs.readFile(path.join(repo.root, "skillsets/team/AGENTS.md"), "utf8")).toBe(
      "uncommitted edit",
    );
  });
});

test("fetches newly published tags without changing the checkout or local edits", async () => {
  const remote = await makeGitRepository();
  try {
    await releaseGitUnit(remote, "skillsets/team");
    await repo.git("remote", "add", "origin", remote.root);
    await repo.git("fetch", "origin", "--tags");
    await repo.git("checkout", "-b", "editing", "origin/main");
    await repo.write("skillsets/team/AGENTS.md", "local author work");
    const newer = await releaseGitUnit(remote, "skillsets/team", "2.0.0");
    const result = await published();
    expect(result.layers[0]?.instructions).toContain("team 2.0.0");
    expect(result.identities[0]?.sha).toBe(newer);
    expect(await repo.git("branch", "--show-current")).toBe("editing");
    expect(await fs.readFile(path.join(repo.root, "skillsets/team/AGENTS.md"), "utf8")).toBe(
      "local author work",
    );
  } finally {
    await remote.cleanup();
  }
});

test("rejects a dependency SHA that has the right identity/version but differs from its release tag", async () => {
  await releaseGitUnit(repo, "skills/review");
  await repo.write("skills/review/SKILL.md", "unreleased same-version changes");
  const forged = await repo.commit();
  await releaseGitUnit(repo, "skillsets/team", "1.0.0", {
    dependencies: { skills: { review: "1.0.0" } },
    resolved: { "skills/review": { version: "1.0.0", sha: forged } },
  });
  await expect(published()).rejects.toThrow(/commit|tag|mapping|release|sha/i);
});

test("rejects a published root symlink", async () => {
  await writeGitUnit(repo, "skillsets/team");
  await fs.rm(path.join(repo.root, "skillsets/team/AGENTS.md"));
  await fs.symlink("../../../outside", path.join(repo.root, "skillsets/team/AGENTS.md"));
  await repo.commit();
  await repo.git("tag", "skillsets/team@1.0.0");
  await expect(published()).rejects.toThrow(/symlink|unsafe/i);
});

test("terminates a published dependency cycle and retains each pinned unit once", async () => {
  await writeGitUnit(repo, "skills/a", "1.0.0", { dependencies: { skills: { b: "1.0.0" } } });
  await writeGitUnit(repo, "skills/b", "1.0.0", { dependencies: { skills: { a: "1.0.0" } } });
  const sha = await repo.commit();
  await repo.git("tag", "skills/a@1.0.0");
  await repo.git("tag", "skills/b@1.0.0");
  await releaseGitUnit(repo, "skillsets/team", "1.0.0", {
    dependencies: { skills: { a: "1.0.0" } },
    resolved: { "skills/a": { version: "1.0.0", sha }, "skills/b": { version: "1.0.0", sha } },
  });
  expect((await published()).layers[0]?.skills.map((unit) => unit.name).sort()).toEqual(["a", "b"]);
});

describe("local source preview and safety", () => {
  test("reads uncommitted root and sibling dependency content without contacting origin", async () => {
    await writeGitUnit(repo, "skills/review", "1.0.0", { contents: "uncommitted review" });
    await writeGitUnit(repo, "skillsets/team", "1.0.0", {
      contents: "uncommitted root",
      dependencies: { skills: { review: "1.0.0" } },
    });
    await repo.git("remote", "add", "origin", path.join(repo.root, "unavailable"));
    const result = await prepareSources(
      { repository: repo.root, names: ["team"], local: true },
      repo.env,
    );
    expect(result.layers[0]?.instructions).toBe("uncommitted root");
    expect(result.layers[0]?.skills[0]?.files).toContainEqual({
      relative: "SKILL.md",
      contents: "uncommitted review",
    });
    expect(result.identities[0]?.mode).toBe("local");
  });

  test.each(["../outside", "/tmp/outside", "team/../../outside"])(
    "rejects unsafe requested name %s",
    async (name) => {
      await expect(
        prepareSources({ repository: repo.root, names: [name], local: true }, repo.env),
      ).rejects.toThrow(/name|path|outside|invalid|unsafe/i);
    },
  );

  test("rejects a root instruction symlink escaping the repository", async () => {
    const outside = await makeGitRepository();
    try {
      await outside.write("secret", "outside contents");
      await writeGitUnit(repo, "skillsets/team");
      await fs.rm(path.join(repo.root, "skillsets/team/AGENTS.md"));
      await fs.symlink(
        path.join(outside.root, "secret"),
        path.join(repo.root, "skillsets/team/AGENTS.md"),
      );
      await expect(
        prepareSources({ repository: repo.root, names: ["team"], local: true }, repo.env),
      ).rejects.toThrow(/symlink|outside|unsafe/i);
    } finally {
      await outside.cleanup();
    }
  });

  test.each(["nori.json", "hooks.json"])("rejects an escaping root %s symlink", async (file) => {
    const outside = await makeGitRepository();
    try {
      await writeGitUnit(repo, "skillsets/team");
      await outside.write(
        "secret",
        file === "nori.json"
          ? JSON.stringify({ name: "team", version: "1.0.0", type: "skillset" })
          : "{}",
      );
      await fs.rm(path.join(repo.root, "skillsets/team", file), { force: true });
      await fs.symlink(
        path.join(outside.root, "secret"),
        path.join(repo.root, "skillsets/team", file),
      );
      await expect(
        prepareSources({ repository: repo.root, names: ["team"], local: true }, repo.env),
      ).rejects.toThrow(/symlink|outside|unsafe/i);
    } finally {
      await outside.cleanup();
    }
  });

  test("rejects a working-tree dependency below its declared floor", async () => {
    await writeGitUnit(repo, "skills/review");
    await writeGitUnit(repo, "skillsets/team", "1.0.0", {
      dependencies: { skills: { review: "2.0.0" } },
    });
    await expect(
      prepareSources({ repository: repo.root, names: ["team"], local: true }, repo.env),
    ).rejects.toThrow(/floor|version|dependency|require/i);
  });

  test("reports unsupported supporting files without corrupting their bytes into text", async () => {
    await writeGitUnit(repo, "skillsets/team");
    await repo.write("skillsets/team/inlined-skills/review/SKILL.md", "review");
    await fs.writeFile(
      path.join(repo.root, "skillsets/team/inlined-skills/review/image.bin"),
      Buffer.from([0xff, 0xfe]),
    );
    const result = await prepareSources(
      { repository: repo.root, names: ["team"], local: true },
      repo.env,
    );
    expect(result.layers[0]?.problems.join("\n")).toMatch(/image.bin.*(text|unsupported)/i);
    expect(result.layers[0]?.skills[0]?.files.map((file) => file.relative)).toEqual(["SKILL.md"]);
  });
});

test("rejects scripts on a non-skill manifest under registrar manifest rules", async () => {
  await writeGitUnit(repo, "skillsets/team");
  await repo.write(
    "skillsets/team/nori.json",
    JSON.stringify({ name: "team", type: "skillset", version: "1.0.0", scripts: ["run.sh"] }),
  );
  await repo.commit();
  await repo.git("tag", "skillsets/team@1.0.0");
  await expect(published()).rejects.toThrow(/scripts.*skill/i);
});

test("recursively peels nested annotated release tags to their commit", async () => {
  await writeGitUnit(repo, "skillsets/team");
  const sha = await repo.commit();
  await repo.git("tag", "-a", "inner", "-m", "inner annotation");
  await repo.git("tag", "-a", "skillsets/team@1.0.0", "inner", "-m", "outer annotation");
  expect((await published()).identities[0]?.sha).toBe(sha);
});

test("validates each requested dependency version even when roots share its commit", async () => {
  const sha = await releaseGitUnit(repo, "skills/review");
  await repo.git("tag", "skills/review@2.0.0", sha);
  await releaseGitUnit(repo, "skillsets/first", "1.0.0", {
    dependencies: { skills: { review: "1.0.0" } },
    resolved: { "skills/review": { version: "1.0.0", sha } },
  });
  await releaseGitUnit(repo, "skillsets/second", "1.0.0", {
    dependencies: { skills: { review: "1.0.0" } },
    resolved: { "skills/review": { version: "2.0.0", sha } },
  });
  await expect(
    prepareSources({ repository: repo.root, names: ["first", "second"] }, repo.env),
  ).rejects.toThrow(/identity|version/i);
});

test("uses the selected checkout despite ambient Git repository overrides", async () => {
  const other = await makeGitRepository();
  try {
    await releaseGitUnit(repo, "skillsets/team", "1.0.0", { contents: "selected source" });
    await releaseGitUnit(other, "skillsets/team", "1.0.0", { contents: "other source" });
    const result = await prepareSources(
      { repository: repo.root, names: ["team"] },
      {
        ...repo.env,
        GIT_DIR: path.join(other.root, ".git"),
        GIT_WORK_TREE: other.root,
      },
    );
    expect(result.layers[0]?.instructions).toBe("selected source");
  } finally {
    await other.cleanup();
  }
});

test("reads the locked Git object instead of a local replacement object", async () => {
  const original = await releaseGitUnit(repo, "skillsets/team", "1.0.0", {
    contents: "published source",
  });
  await repo.write("skillsets/team/AGENTS.md", "replacement source");
  const replacement = await repo.commit();
  await repo.git("replace", original, replacement);
  expect((await published()).layers[0]?.instructions).toBe("published source");
});
