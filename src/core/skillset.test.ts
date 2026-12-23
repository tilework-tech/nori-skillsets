import fs from "node:fs/promises";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { readSkillset, type Skillset } from "./skillset.js";
import { writeSkillset } from "../testing/skillsets.js";
import { makeTmpHome, type TmpHome } from "../testing/tmpHome.js";

let tmp: TmpHome;

beforeEach(async () => {
  tmp = await makeTmpHome();
});

afterEach(async () => {
  await tmp.cleanup();
});

/** The skillset a name resolves to, failing the test if it could not be read at all. */
const read = async (name: string): Promise<Skillset> => {
  const result = await readSkillset(name, tmp.env);
  if (!result.ok) {
    throw new Error(`expected a skillset, got ${result.code}: ${result.message}`);
  }
  return result.skillset;
};

/** The names of a unit list, sorted, so a test does not depend on directory read order. */
const names = (units: ReadonlyArray<{ name: string }>): Array<string> =>
  units.map((unit) => unit.name).sort();

describe("a skillset carrying nothing but a manifest and an instruction file", () => {
  test("reports no skills rather than treating their absence as a problem", async () => {
    await writeSkillset(tmp, "solo", { instructions: "hello\n" });

    const skillset = await read("solo");

    expect(skillset.skills).toEqual([]);
    expect(skillset.problems).toEqual([]);
  });
});

describe("the skills in a skillset's skills folder", () => {
  test("are all read, its own members and the shared ones copied in alike", async () => {
    // A release copies shared skills into the same folder as the skillset's own, so both are
    // simply the skillset's skills; a copied one keeps the version its nori.json records.
    await writeSkillset(tmp, "mixed", {
      skills: {
        quux: { files: { "SKILL.md": "quux\n" } },
        zeta: { version: "2.0.0", files: { "SKILL.md": "zeta\n" } },
      },
    });

    const skillset = await read("mixed");

    expect(names(skillset.skills)).toEqual(["quux", "zeta"]);
    expect(skillset.skills.find((skill) => skill.name === "quux")?.version).toBeUndefined();
    expect(skillset.skills.find((skill) => skill.name === "zeta")?.version).toBe("2.0.0");
    expect(skillset.problems).toEqual([]);
  });

  test("leave the unit's nori.json out of the files it ships", async () => {
    await writeSkillset(tmp, "shipped", {
      skills: { zeta: { version: "2.0.0", files: { "SKILL.md": "zeta\n" } } },
    });

    const skillset = await read("shipped");

    expect(skillset.skills[0]?.files.map((file) => file.relative)).toEqual(["SKILL.md"]);
  });
});

describe("a skill directory with no SKILL.md in it", () => {
  test("is skipped and named, leaving the rest of the skillset usable", async () => {
    // Principle 7: a damaged unit degrades that unit, not the whole compile. The message has to
    // name the unit, or the reader has no way to find the one that was skipped.
    await writeSkillset(tmp, "partial", {
      skills: {
        good: { files: { "SKILL.md": "fine\n" } },
        quux: { files: { "notes.txt": "no skill here\n" } },
      },
    });

    const skillset = await read("partial");

    expect(names(skillset.skills)).toEqual(["good"]);
    expect(skillset.problems.join("\n")).toContain("quux");
  });
});

describe("a shared skill copied in whose own manifest is damaged", () => {
  test("stays usable, without the version it can no longer prove", async () => {
    await writeSkillset(tmp, "damaged", {
      skills: { zeta: { version: "2.0.0", files: { "SKILL.md": "zeta\n" } } },
      extraFiles: { "skills/zeta/nori.json": "{ not json" },
    });

    const skillset = await read("damaged");

    expect(names(skillset.skills)).toEqual(["zeta"]);
    expect(skillset.skills[0]?.version).toBeUndefined();
    expect(skillset.problems.join("\n")).toContain("zeta");
  });
});

describe("a skillset written before AGENTS.md was the cross-agent name", () => {
  test("still has its instructions read from CLAUDE.md", async () => {
    await writeSkillset(tmp, "legacy", {
      instructions: "old but mine\n",
      instructionsFile: "CLAUDE.md",
    });

    expect((await read("legacy")).instructions).toBe("old but mine\n");
  });

  test("is told when it has both, since only one of them is compiled", async () => {
    await writeSkillset(tmp, "twofaced", {
      instructions: "the one that wins\n",
      extraFiles: { "CLAUDE.md": "the one that does not\n" },
    });

    const skillset = await read("twofaced");

    expect(skillset.instructions).toBe("the one that wins\n");
    expect(skillset.problems.join("\n")).toContain("CLAUDE.md");
  });
});

describe("a name that is not in the cache", () => {
  test("is refused with the nearest thing that is", async () => {
    await writeSkillset(tmp, "senior-swe", {});

    const result = await readSkillset("senior-sew", tmp.env);

    if (result.ok) {
      throw new Error("expected a refusal");
    }
    expect(result.code).toBe("SKILLSET_NOT_FOUND");
    expect(result.suggestions).toEqual(["senior-swe"]);
  });

  test("is refused rather than escaping the cache when it names a path", async () => {
    const result = await readSkillset("../../etc", tmp.env);

    if (result.ok) {
      throw new Error("expected a refusal");
    }
    expect(result.code).toBe("INVALID_NAME");
  });
});

describe("a skillset whose own manifest cannot be read", () => {
  test("is refused, because the layer it would compile to has no version to record", async () => {
    await writeSkillset(tmp, "broken", { rawManifest: "{ not json" });

    const result = await readSkillset("broken", tmp.env);

    if (result.ok) {
      throw new Error("expected a refusal");
    }
    expect(result.code).toBe("SKILLSET_INVALID");
    expect(result.message).toContain("nori.json");
  });
});

describe("subagents", () => {
  test("are read from the agents folder, keeping the version a copied one records", async () => {
    await writeSkillset(tmp, "full", {
      agents: {
        reviewer: { body: "review things\n" },
        auditor: { version: "1.1.0", body: "audit things\n" },
      },
    });

    const skillset = await read("full");

    expect(names(skillset.subagents)).toEqual(["auditor", "reviewer"]);
    expect(skillset.subagents.find((unit) => unit.name === "auditor")?.version).toBe("1.1.0");
    expect(skillset.subagents.find((unit) => unit.name === "reviewer")?.version).toBeUndefined();
  });
});

describe("hooks a skillset carries at the cache entry root", () => {
  test("reads hooks.json and includes it in the skillset", async () => {
    const hooks = {
      PreToolUse: [{ matcher: "Write", hooks: [{ type: "command", command: "echo ok" }] }],
    };
    await writeSkillset(tmp, "hooked", { hooks });

    const skillset = await read("hooked");

    expect(skillset.hooks).toEqual(hooks);
  });

  test("a skillset with no hooks.json has undefined hooks", async () => {
    await writeSkillset(tmp, "plain", { instructions: "just text\n" });

    const skillset = await read("plain");

    expect(skillset.hooks).toBeUndefined();
  });

  test("a malformed hooks.json records a problem and leaves hooks undefined", async () => {
    await writeSkillset(tmp, "bad-hooks", {
      extraFiles: { "hooks.json": "{ not json" },
    });

    const skillset = await read("bad-hooks");

    expect(skillset.hooks).toBeUndefined();
    expect(skillset.problems.join("\n")).toContain("hooks.json");
  });
});

describe("supporting files a skillset ships that are not plain text", () => {
  test("keeps a skill's file that is not valid UTF-8, byte for byte", async () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0xff, 0xfe, 0x00, 0x01]);
    await writeSkillset(tmp, "binary", { skills: { quux: { files: { "SKILL.md": "fine\n" } } } });
    await fs.writeFile(
      path.join(tmp.home, "skillsets", "binary", "skills", "quux", "logo.png"),
      png,
    );

    const skillset = await read("binary");
    const logo = skillset.skills[0]?.files.find((file) => file.relative === "logo.png");

    expect(skillset.problems).toEqual([]);
    expect(Buffer.from(logo?.contents ?? "", logo?.encoding ?? "utf8")).toEqual(png);
  });

  test("still skips a skill whose entry file is not text", async () => {
    await writeSkillset(tmp, "broken", { skills: { quux: { files: { "SKILL.md": "fine\n" } } } });
    await fs.writeFile(
      path.join(tmp.home, "skillsets", "broken", "skills", "quux", "SKILL.md"),
      Buffer.from([0xff, 0xfe, 0x00]),
    );

    const skillset = await read("broken");

    expect(skillset.skills).toEqual([]);
    expect(skillset.problems.join("\n")).toContain("SKILL.md");
  });

  test("says so for a symlink, which it deliberately does not follow", async () => {
    await writeSkillset(tmp, "linked", { skills: { quux: { files: { "SKILL.md": "fine\n" } } } });
    const unit = path.join(tmp.home, "skillsets", "linked", "skills", "quux");
    await fs.symlink(path.join(unit, "SKILL.md"), path.join(unit, "ALIAS.md"));

    const skillset = await read("linked");

    expect(skillset.skills[0]?.files.map((file) => file.relative)).toEqual(["SKILL.md"]);
    expect(skillset.problems.join("\n")).toContain("ALIAS.md");
  });
});
