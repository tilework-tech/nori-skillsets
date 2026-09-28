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
import { prepareSources } from "./gitSource.js";

let repo: GitRepository;
beforeEach(async () => {
  repo = await makeGitRepository();
});
afterEach(async () => {
  await repo.cleanup();
});
const published = (repository = repo.root) =>
  prepareSources({ repository, names: ["team"] }, repo.env);
const local = () =>
  prepareSources({ repository: repo.root, names: ["team"], local: true }, repo.env);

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

  test("reads a release from a Git URL without a clone", async () => {
    const release = await releaseGitUnit(repo, "skillsets/team", "1.0.0", {
      contents: "from the remote",
    });
    const result = await published(`file://${repo.root}`);
    expect(result.layers[0]?.instructions).toBe("from the remote");
    expect(result.identities[0]).toMatchObject({ version: "1.0.0", sha: release });
  });

  test("reads the skillset's own units and the shared units its release copied in", async () => {
    await writeGitUnit(repo, "skills/review", "2.1.0", { contents: "shared review" });
    await writeGitUnit(repo, "agents/auditor", "1.0.0", { contents: "shared auditor" });
    await repo.write("skillsets/team/skills/own/SKILL.md", "own skill");
    await releaseGitUnit(repo, "skillsets/team", "1.0.0", {
      dependencies: { skills: { review: "2.0.0" } },
      copies: ["skills/review", "agents/auditor"],
    });

    const [layer] = (await published()).layers;

    expect(layer?.skills.map((unit) => [unit.name, unit.version])).toEqual([
      ["own", undefined],
      ["review", "2.1.0"],
    ]);
    expect(layer?.skills[1]?.files).toEqual([{ relative: "SKILL.md", contents: "shared review" }]);
    expect(layer?.subagents.map((unit) => unit.name)).toEqual(["auditor"]);
  });

  test("contacts the repository twice for a release: one tag listing and one fetch", async () => {
    await releaseGitUnit(repo, "skillsets/team", "1.0.0");
    await releaseGitUnit(repo, "skillsets/team", "2.0.0");
    const trace = path.join(repo.root, "..", `${path.basename(repo.root)}-trace.json`);
    try {
      await prepareSources(
        { repository: repo.root, names: ["team"] },
        { ...repo.env, GIT_TRACE2_EVENT: trace },
      );
      const events = (await fs.readFile(trace, "utf8"))
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as { event: string; name?: string; hierarchy?: string });
      // Every conversation with the repository is served by one upload-pack on its side.
      expect(
        events
          .filter((event) => event.event === "cmd_name" && event.name === "upload-pack")
          .map((event) => event.hierarchy),
      ).toEqual(["ls-remote/upload-pack", "fetch/upload-pack"]);
    } finally {
      await fs.rm(trace, { force: true });
    }
  });

  test("fetches the release without the history behind it", async () => {
    // The first draft's blob is deleted from the repository, so any fetch that walked history
    // past the release commit would fail on it.
    await writeGitUnit(repo, "skillsets/team", "1.0.0", { contents: "first draft" });
    await repo.commit();
    const draft = await repo.git("rev-parse", "HEAD:skillsets/team/AGENTS.md");
    await releaseGitUnit(repo, "skillsets/team", "1.0.0", { contents: "released" });
    await fs.rm(path.join(repo.root, ".git", "objects", draft.slice(0, 2), draft.slice(2)));

    expect((await published()).layers[0]?.instructions).toBe("released");
  });

  test("reads only the release, not what main holds now", async () => {
    await releaseGitUnit(repo, "skillsets/team", "1.0.0", { contents: "released" });
    await repo.write("skillsets/team/AGENTS.md", "committed later");
    await repo.commit();
    expect((await published()).layers[0]?.instructions).toBe("released");
  });

  test("refuses a release that holds files outside the skillset folder", async () => {
    await writeGitUnit(repo, "skills/review");
    await writeGitUnit(repo, "skillsets/team");
    await repo.commit();
    await repo.git("tag", "-a", "-m", "release", "skillsets/team@1.0.0");
    await expect(published()).rejects.toThrow(/outside skillsets\/team/);
  });

  test("reads a release from a SHA-256 repository", async () => {
    const sha256 = await makeGitRepository("sha256");
    try {
      const release = await releaseGitUnit(sha256, "skillsets/team", "1.0.0", {
        contents: "from sha-256",
      });
      const result = await published(`file://${sha256.root}`);
      expect(result.layers[0]?.instructions).toBe("from sha-256");
      expect(result.identities[0]?.sha).toBe(release);
    } finally {
      await sha256.cleanup();
    }
  });

  test("ignores a hidden folder among a skillset's units", async () => {
    await repo.write("skillsets/team/skills/.draft/nori.json", "{}");
    await repo.write("skillsets/team/skills/.draft/SKILL.md", "draft");
    await releaseGitUnit(repo, "skillsets/team");
    expect((await published()).layers[0]?.skills).toEqual([]);
  });

  test.each([
    ["names another unit", { name: "other", type: "skill" }],
    ["gives another type", { name: "review", type: "subagent" }],
  ])("refuses a copied unit whose manifest %s", async (_, identity) => {
    await writeGitUnit(repo, "skills/review");
    await repo.write("skills/review/nori.json", JSON.stringify({ ...identity, version: "1.0.0" }));
    await releaseGitUnit(repo, "skillsets/team", "1.0.0", { copies: ["skills/review"] });
    await expect(published()).rejects.toThrow(/skills\/review/);
  });

  test("refuses a unit manifest in a folder whose name is not a valid unit name", async () => {
    await repo.write(
      "skillsets/team/skills/review.lock/nori.json",
      JSON.stringify({ name: "review", version: "1.0.0", type: "skill" }),
    );
    await repo.write("skillsets/team/skills/review.lock/SKILL.md", "review");
    await releaseGitUnit(repo, "skillsets/team");
    await expect(published()).rejects.toThrow(/review\.lock/);
  });

  test("does not silently fall back when the highest release is malformed", async () => {
    await releaseGitUnit(repo, "skillsets/team");
    await repo.write("skillsets/team/nori.json", "{broken");
    await repo.commit();
    await tagRelease(repo, "skillsets/team", "2.0.0");
    await expect(published()).rejects.toThrow(/manifest|nori.json|invalid|parse/i);
  });

  test("requires a release tag even if authored content exists", async () => {
    await writeGitUnit(repo, "skillsets/team");
    await repo.commit();
    await expect(published()).rejects.toThrow(/layer --local/);
  });

  test("rejects a published root symlink", async () => {
    await writeGitUnit(repo, "skillsets/team");
    await fs.rm(path.join(repo.root, "skillsets/team/AGENTS.md"));
    await fs.symlink("../../../outside", path.join(repo.root, "skillsets/team/AGENTS.md"));
    await repo.commit();
    await tagRelease(repo, "skillsets/team", "1.0.0");
    await expect(published()).rejects.toThrow(/symlink|unsafe/i);
  });

  test("rejects scripts on a non-skill manifest under registrar manifest rules", async () => {
    await writeGitUnit(repo, "skillsets/team");
    await repo.write(
      "skillsets/team/nori.json",
      JSON.stringify({ name: "team", type: "skillset", version: "1.0.0", scripts: ["run.sh"] }),
    );
    await repo.commit();
    await tagRelease(repo, "skillsets/team", "1.0.0");
    await expect(published()).rejects.toThrow(/scripts.*skill/i);
  });
});

describe("repository values that are not repositories", () => {
  test("never hands a value that looks like an option to Git", async () => {
    const marker = path.join(repo.root, "..", `${path.basename(repo.root)}-ran`);
    await expect(
      prepareSources(
        { repository: "--upload-pack=touch $NORI_MARKER;false :x", names: ["team"] },
        { ...repo.env, NORI_MARKER: marker },
      ),
    ).rejects.toThrow();
    await expect(fs.access(marker)).rejects.toThrow();
  });

  test("refuses a remote helper transport", async () => {
    const marker = path.join(repo.root, "..", `${path.basename(repo.root)}-helper-ran`);
    await expect(
      prepareSources({ repository: `ext::sh -c touch% ${marker}`, names: ["team"] }, repo.env),
    ).rejects.toThrow();
    await expect(fs.access(marker)).rejects.toThrow();
  });
});

describe("the repository a checkout names", () => {
  test("reads releases from the checkout's origin without changing the checkout", async () => {
    const checkout = await makeGitRepository();
    try {
      await releaseGitUnit(repo, "skillsets/team");
      await checkout.git("remote", "add", "origin", repo.root);
      await checkout.git("fetch", "origin", "main");
      await checkout.git("checkout", "-b", "editing", "origin/main");
      await checkout.write("skillsets/team/AGENTS.md", "local author work");
      const newer = await releaseGitUnit(repo, "skillsets/team", "2.0.0");

      const result = await published(checkout.root);

      expect(result.layers[0]?.instructions).toContain("team 2.0.0");
      expect(result.identities[0]?.sha).toBe(newer);
      expect(await checkout.git("tag", "--list")).toBe("");
      expect(await checkout.git("branch", "--show-current")).toBe("editing");
      expect(await fs.readFile(path.join(checkout.root, "skillsets/team/AGENTS.md"), "utf8")).toBe(
        "local author work",
      );
    } finally {
      await checkout.cleanup();
    }
  });

  test("fails rather than reading stale local tags when the remote cannot be reached", async () => {
    await releaseGitUnit(repo, "skillsets/team");
    await repo.git("remote", "add", "origin", path.join(repo.root, "missing-remote"));
    await expect(published()).rejects.toThrow(/missing-remote|repository|remote/i);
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
});

describe("local source preview and safety", () => {
  test("reads uncommitted content and copies shared dependencies from the working tree", async () => {
    await writeGitUnit(repo, "agents/auditor", "1.0.0", { contents: "uncommitted auditor" });
    await writeGitUnit(repo, "skills/review", "1.2.0", {
      contents: "uncommitted review",
      dependencies: { agents: { auditor: "1.0.0" } },
    });
    await writeGitUnit(repo, "skillsets/team", "1.0.0", {
      contents: "uncommitted root",
      dependencies: { skills: { review: "1.0.0" } },
    });
    await repo.git("remote", "add", "origin", path.join(repo.root, "unavailable"));

    const result = await local();

    const [layer] = result.layers;
    expect(layer?.instructions).toBe("uncommitted root");
    expect(layer?.skills.map((unit) => [unit.name, unit.version])).toEqual([["review", "1.2.0"]]);
    expect(layer?.skills[0]?.files).toContainEqual({
      relative: "SKILL.md",
      contents: "uncommitted review",
    });
    expect(layer?.subagents.map((unit) => unit.name)).toEqual(["auditor"]);
    expect(result.identities[0]?.mode).toBe("local");
  });

  test("keeps the skillset's own unit over a shared one of the same name, and says so", async () => {
    await writeGitUnit(repo, "agents/auditor");
    await writeGitUnit(repo, "skills/review", "1.0.0", {
      contents: "shared review",
      dependencies: { agents: { auditor: "1.0.0" } },
    });
    await writeGitUnit(repo, "skillsets/team", "1.0.0", {
      dependencies: { skills: { review: "1.0.0" } },
    });
    await repo.write("skillsets/team/skills/review/SKILL.md", "own review");

    const [layer] = (await local()).layers;

    expect(layer?.skills[0]?.files).toEqual([{ relative: "SKILL.md", contents: "own review" }]);
    expect(layer?.subagents.map((unit) => unit.name)).toEqual(["auditor"]);
    expect(layer?.problems.join("\n")).toMatch(
      /skillsets\/team\/skills\/review.*skills\/review|skills\/review.*skillsets\/team\/skills\/review/,
    );
  });

  test("refuses a unit whose manifest does not match its folder, as a release read would", async () => {
    await writeGitUnit(repo, "skillsets/team");
    await repo.write("skillsets/team/skills/review/SKILL.md", "review");
    await repo.write(
      "skillsets/team/skills/review/nori.json",
      JSON.stringify({ name: "other", version: "1.0.0", type: "skill" }),
    );
    await expect(local()).rejects.toThrow(/skills\/review/);
  });

  test("refuses a shared dependency the working tree does not have", async () => {
    await writeGitUnit(repo, "skillsets/team", "1.0.0", {
      dependencies: { skills: { review: "1.0.0" } },
    });
    await expect(local()).rejects.toThrow(/skills\/review/);
  });

  test("needs a checkout rather than a Git URL", async () => {
    await expect(
      prepareSources({ repository: `file://${repo.root}`, names: ["team"], local: true }, repo.env),
    ).rejects.toThrow(/checkout/i);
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
      await expect(local()).rejects.toThrow(/symlink|outside|unsafe/i);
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
      await expect(local()).rejects.toThrow(/symlink|outside|unsafe/i);
    } finally {
      await outside.cleanup();
    }
  });

  test("reports unsupported supporting files without corrupting their bytes into text", async () => {
    await writeGitUnit(repo, "skillsets/team");
    await repo.write("skillsets/team/skills/review/SKILL.md", "review");
    await fs.writeFile(
      path.join(repo.root, "skillsets/team/skills/review/image.bin"),
      Buffer.from([0xff, 0xfe]),
    );
    const result = await local();
    expect(result.layers[0]?.problems.join("\n")).toMatch(/image.bin.*(text|unsupported)/i);
    expect(result.layers[0]?.skills[0]?.files.map((file) => file.relative)).toEqual(["SKILL.md"]);
  });
});
