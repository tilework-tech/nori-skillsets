import { describe, expect, test } from "vitest";

import {
  demoLikeSnapshot,
  skillMd,
  v1Package,
  v1Skill,
  v1SkillsetManifest,
} from "../testing/v1Fixtures.js";
import {
  planMigration,
  treeDigest,
  type PlanEntry,
  type Provenance,
  type UnitFiles,
} from "./migrateV1.js";
import { markExecutable } from "./tar.js";

const plan = (options: Partial<Parameters<typeof planMigration>[0]> = {}): Array<PlanEntry> =>
  planMigration({
    snapshot: demoLikeSnapshot(),
    existing: new Map(),
    provenance: { version: 1, units: {} },
    tags: new Set(),
    overwrite: false,
    ...options,
  });

const entry = (entries: Array<PlanEntry>, unit: string): PlanEntry => {
  const found = entries.find((candidate) => candidate.unit === unit);
  if (found === undefined) throw new Error(`no plan entry for ${unit}`);
  return found;
};

const text = (files: UnitFiles | undefined, name: string): string | undefined =>
  files?.get(name)?.toString("utf8");

const manifest = (files: UnitFiles | undefined): Record<string, unknown> =>
  JSON.parse(text(files, "nori.json") ?? "null") as Record<string, unknown>;

describe("converting shared skills and agents", () => {
  test("writes every v1 skill to skills/<name> with a v2 manifest", () => {
    const skill = entry(plan(), "skills/webapp-testing");
    expect(skill.status).toBe("create");
    expect(skill.v1).toEqual({ kind: "skill", name: "webapp-testing", version: "2.1.1" });
    expect(manifest(skill.files)).toEqual({
      name: "webapp-testing",
      version: "2.1.1",
      type: "skill",
      description: "Use when testing webapp-testing.",
    });
    expect(text(skill.files, "SKILL.md")).toBe(skillMd("webapp-testing"));
  });

  test("keeps supporting files, including binary ones, byte for byte", () => {
    const skill = entry(plan(), "skills/remote-browser-cdp-kvm");
    expect([...(skill.files?.keys() ?? [])].sort()).toEqual([
      "SKILL.md",
      "assets/logo.png",
      "nori.json",
      "package.json",
      "scripts/bcdp.mjs",
    ]);
    expect(skill.files?.get("assets/logo.png")).toEqual(Buffer.from([137, 80, 78, 71, 0, 255]));
  });

  test("writes every v1 subagent to agents/<name> with type subagent", () => {
    const agent = entry(plan(), "agents/nori-code-reviewer");
    expect(agent.status).toBe("create");
    expect(manifest(agent.files)).toMatchObject({ name: "nori-code-reviewer", type: "subagent" });
    expect(agent.files?.has("SUBAGENT.md")).toBe(true);
  });

  test("reports v1 manifest fields v2 has no place for", () => {
    const snapshot = demoLikeSnapshot();
    snapshot.skills = [
      v1Package("skill", "authored", "1.0.0", {
        "nori.json": JSON.stringify({
          name: "authored",
          version: "1.0.0",
          type: "skill",
          author: "a@example.com",
          repository: "https://example.com/r",
          license: "MIT",
          keywords: ["x"],
        }),
        "SKILL.md": skillMd("authored"),
      }),
    ];
    const skill = entry(plan({ snapshot }), "skills/authored");
    expect(manifest(skill.files)).toEqual({
      name: "authored",
      version: "1.0.0",
      type: "skill",
      license: "MIT",
      keywords: ["x"],
    });
    expect(skill.warnings.join("\n")).toMatch(/author.*repository/);
  });

  test("cannot convert a unit whose name v2 refuses, or that has no SKILL.md", () => {
    const snapshot = demoLikeSnapshot();
    snapshot.skills = [
      v1Skill("Bad_Name", "1.0.0"),
      v1Package("skill", "empty", "1.0.0", { "nori.json": "{}" }),
    ];
    const entries = plan({ snapshot });
    expect(entry(entries, "skills/Bad_Name").status).toBe("cannot-convert");
    expect(entry(entries, "skills/Bad_Name").reasons.join()).toMatch(/lowercase/);
    expect(entry(entries, "skills/empty").reasons.join()).toMatch(/SKILL\.md/);
  });

  test("cannot convert a skill carrying a nested nori.json, which v2 rejects", () => {
    const snapshot = demoLikeSnapshot();
    snapshot.skills = [v1Skill("nested", "1.0.0", { "vendor/x/nori.json": "{}" })];
    const skill = entry(plan({ snapshot }), "skills/nested");
    expect(skill.status).toBe("cannot-convert");
    expect(skill.reasons.join()).toMatch(/vendor\/x\/nori\.json/);
  });

  test("cannot convert a package whose v1 archive could not be read, nor its dependents", () => {
    const snapshot = demoLikeSnapshot();
    snapshot.skills[0] = {
      ...v1Skill("webapp-testing", "2.1.1"),
      files: new Map(),
      unreadable: "the v1 registrar answered HTTP 404 for its tarball",
    };
    const entries = plan({ snapshot });
    expect(entry(entries, "skills/webapp-testing")).toMatchObject({ status: "cannot-convert" });
    expect(entry(entries, "skills/webapp-testing").reasons).toEqual([
      "the v1 registrar answered HTTP 404 for its tarball",
    ]);
    expect(entry(entries, "skillsets/high-autonomy").reasons.join()).toMatch(
      /webapp-testing, which cannot convert/,
    );
  });

  test("drops Git metadata a v1 upload swept up, and says so", () => {
    const snapshot = demoLikeSnapshot();
    snapshot.skills = [
      v1Skill("swept", "1.0.0", { ".git/HEAD": "ref: x", "vendor/.git": "gitdir: y" }),
    ];
    snapshot.skillsets.push(
      v1Package("skillset", "swept-set", "1.0.0", {
        "nori.json": v1SkillsetManifest("swept-set", "1.0.0"),
        "AGENTS.md": "x",
        ".git/config": "[core]",
        ".worktrees/wip/.git": "gitdir: z",
      }),
    );
    const entries = plan({ snapshot });
    const skill = entry(entries, "skills/swept");
    expect([...(skill.files?.keys() ?? [])].sort()).toEqual(["SKILL.md", "nori.json"]);
    expect(skill.warnings.join()).toMatch(/Git metadata.*\.git\/HEAD/);
    const skillset = entry(entries, "skillsets/swept-set");
    expect(
      [...(skillset.files?.keys() ?? [])].some((name) => name.split("/").includes(".git")),
    ).toBe(false);
  });

  test("cannot convert a version that is not exact semver", () => {
    const snapshot = demoLikeSnapshot();
    snapshot.skills = [v1Skill("loose", "1.0")];
    expect(entry(plan({ snapshot }), "skills/loose").reasons.join()).toMatch(/1\.0/);
  });
});

describe("converting skillsets", () => {
  test("maps dependencies to floors, subagents to agents, and slash commands to commands", () => {
    const skillset = entry(plan(), "skillsets/high-autonomy");
    expect(skillset.status).toBe("create");
    expect(manifest(skillset.files)).toEqual({
      name: "high-autonomy",
      version: "2.0.21",
      type: "skillset",
      description: "Change note written as the description",
      dependencies: {
        skills: { "nori-design": "3.0.0", "webapp-testing": "2.1.1" },
        agents: { "nori-code-reviewer": "2.1.1" },
      },
    });
    expect(text(skillset.files, "commands/nori-init-docs.md")).toMatch(/Do it/);
    expect(skillset.files?.has("slashcommands/nori-init-docs.md")).toBe(false);
  });

  test("warns when a pinned dependency will resolve to a newer migrated version", () => {
    const skillset = entry(plan(), "skillsets/high-autonomy");
    expect(skillset.warnings.join("\n")).toMatch(/nori-design 3\.0\.0.*4\.0\.3/);
  });

  test("keeps authored extra files and drops v1-only metadata with a note", () => {
    const skillset = entry(plan(), "skillsets/high-autonomy");
    expect(text(skillset.files, "README.md")).toBe("# readme\n");
    expect(text(skillset.files, "docs.md")).toBe("# docs\n");
    expect(skillset.files?.has("skills.json")).toBe(false);
    expect(skillset.warnings.join("\n")).toMatch(/skills\.json/);
  });

  test("flags template markers v2 does not expand", () => {
    const warnings = entry(plan(), "skillsets/high-autonomy").warnings.join("\n");
    expect(warnings).toMatch(/\{\{slack\}\}/);
    expect(warnings).not.toMatch(/skills_dir/);
  });

  test("turns inline skills and subagents into manifest-free members", () => {
    const skillset = entry(plan(), "skillsets/default-agent");
    expect([...(skillset.files?.keys() ?? [])].sort()).toEqual([
      "AGENTS.md",
      "agents/nori-task-runner/SUBAGENT.md",
      "nori.json",
      "skills/getting-access/SKILL.md",
    ]);
    expect(manifest(skillset.files)).not.toHaveProperty("dependencies");
  });

  test("moves flat subagent files into agents/<name>/SUBAGENT.md and CLAUDE.md to AGENTS.md", () => {
    const skillset = entry(plan(), "skillsets/researcher");
    expect(text(skillset.files, "agents/nori-codebase-locator/SUBAGENT.md")).toMatch(
      /You are nori-codebase-locator/,
    );
    expect(text(skillset.files, "AGENTS.md")).toBe("# Researcher\n");
    expect(skillset.files?.has("CLAUDE.md")).toBe(false);
    expect(skillset.files?.has("profile.json")).toBe(false);
  });

  test("declares materialized and identical inline copies as dependencies, keeps edited ones", () => {
    const skillset = entry(plan(), "skillsets/growth-ops");
    expect(manifest(skillset.files)).toMatchObject({
      dependencies: { skills: { "making-feature-showcases": "1.0.9", "nori-design": "4.0.3" } },
    });
    expect(skillset.files?.has("skills/nori-design/SKILL.md")).toBe(false);
    expect(skillset.files?.has("skills/making-feature-showcases/SKILL.md")).toBe(false);
    expect(text(skillset.files, "skills/organizing-work-into-linear/SKILL.md")).toMatch(/Edited/);
    expect(skillset.warnings.join("\n")).toMatch(/organizing-work-into-linear.*shadows/);
  });

  test("writes an empty AGENTS.md for a skillset without instructions, and floors ranges", () => {
    const skillset = entry(plan(), "skillsets/video-editor");
    expect(text(skillset.files, "AGENTS.md")).toBe("");
    expect(manifest(skillset.files)).toMatchObject({
      dependencies: { skills: { "remote-browser-cdp-kvm": "2.2.1" } },
    });
    expect(skillset.warnings.join("\n")).toMatch(/"\*"/);
  });

  test("cannot convert MCP servers or dependencies the org does not have", () => {
    const entries = plan();
    expect(entry(entries, "skillsets/with-mcp").status).toBe("cannot-convert");
    expect(entry(entries, "skillsets/with-mcp").reasons.join()).toMatch(/mcp/);
    expect(entry(entries, "skillsets/dangling").reasons.join()).toMatch(/not-in-this-org/);
  });

  test("cannot convert a skillset whose dependency cannot convert", () => {
    const snapshot = demoLikeSnapshot();
    snapshot.skills.push(v1Skill("Broken", "1.0.0"));
    snapshot.skillsets.push(
      v1Package("skillset", "uses-broken", "1.0.0", {
        "nori.json": v1SkillsetManifest("uses-broken", "1.0.0", {
          dependencies: { skills: { Broken: "1.0.0" } },
        }),
        "AGENTS.md": "x",
      }),
    );
    const skillset = entry(plan({ snapshot }), "skillsets/uses-broken");
    expect(skillset.status).toBe("cannot-convert");
    expect(skillset.reasons.join()).toMatch(/Broken.*cannot convert/);
  });

  test("cannot convert anything that depends, through shared units, on a missing one", () => {
    const depending = (name: string, on: string) =>
      v1Skill(name, "1.0.0", {
        "nori.json": JSON.stringify({
          name,
          version: "1.0.0",
          type: "skill",
          dependencies: { skills: { [on]: "1.0.0" } },
        }),
      });
    const snapshot = demoLikeSnapshot();
    snapshot.skills.push(depending("a-first", "b-second"), depending("b-second", "missing"));
    snapshot.skillsets.push(
      v1Package("skillset", "uses-chain", "1.0.0", {
        "nori.json": v1SkillsetManifest("uses-chain", "1.0.0", {
          dependencies: { skills: { "a-first": "1.0.0" } },
        }),
        "AGENTS.md": "x",
      }),
    );
    const entries = plan({ snapshot });
    expect(entry(entries, "skills/b-second").reasons.join()).toMatch(/missing/);
    expect(entry(entries, "skills/a-first").status).toBe("cannot-convert");
    expect(entry(entries, "skills/a-first").reasons.join()).toMatch(/b-second.*cannot convert/);
    expect(entry(entries, "skillsets/uses-chain").status).toBe("cannot-convert");
    expect(entry(entries, "skillsets/uses-chain").reasons.join()).toMatch(/a-first.*cannot/);
  });

  test("skips the centrally managed tier and says why", () => {
    const skipped = entry(plan(), "skillsets/sessions-platform");
    expect(skipped.status).toBe("skipped");
    expect(skipped.reasons.join()).toMatch(/central/);
    expect(skipped.files).toBeUndefined();
  });

  test("lists shared units before the skillsets that depend on them", () => {
    const units = plan().map((candidate) => candidate.unit);
    const lastShared = Math.max(
      ...units.map((unit, index) => (unit.startsWith("skillsets/") ? -1 : index)),
    );
    const firstSkillset = units.findIndex((unit) => unit.startsWith("skillsets/"));
    expect(lastShared).toBeLessThan(firstSkillset);
  });
});

describe("planning against the v2 repo", () => {
  const first = plan();
  const migrated = new Map(
    first.filter((e) => e.files !== undefined).map((e) => [e.unit, e.files as UnitFiles]),
  );
  const provenance: Provenance = {
    version: 1,
    units: Object.fromEntries(
      first
        .filter((e) => e.files !== undefined)
        .map((e) => [
          e.unit,
          {
            v1Version: e.v1.version,
            v1Sha: e.v1Sha ?? "",
            digest: treeDigest(e.files as UnitFiles),
          },
        ]),
    ),
  };

  test("a re-run against its own output changes nothing", () => {
    const again = plan({ existing: migrated, provenance });
    expect(
      again.filter((e) => e.status === "create" || e.status === "update").map((e) => e.unit),
    ).toEqual([]);
  });

  test("updates only the unit whose v1 latest changed", () => {
    const snapshot = demoLikeSnapshot();
    snapshot.skills[0] = v1Skill("webapp-testing", "2.1.2");
    const again = plan({ snapshot, existing: migrated, provenance });
    expect(
      again.filter((e) => e.status === "update" || e.status === "create").map((e) => e.unit),
    ).toEqual(["skills/webapp-testing"]);
  });

  test("keeps v2 edits when v1 has not changed since the last migration", () => {
    const edited = new Map(migrated);
    edited.set("skills/webapp-testing", new Map([["SKILL.md", Buffer.from("edited in v2")]]));
    const again = plan({ existing: edited, provenance });
    const skill = entry(again, "skills/webapp-testing");
    expect(skill.status).toBe("unchanged");
    expect(skill.warnings.join()).toMatch(/edited in v2/);
  });

  test("refuses to overwrite v2 edits when v1 changed too, unless told to", () => {
    const snapshot = demoLikeSnapshot();
    snapshot.skills[0] = v1Skill("webapp-testing", "2.1.2");
    const edited = new Map(migrated);
    edited.set("skills/webapp-testing", new Map([["SKILL.md", Buffer.from("edited in v2")]]));
    expect(
      entry(plan({ snapshot, existing: edited, provenance }), "skills/webapp-testing"),
    ).toMatchObject({
      status: "cannot-convert",
    });
    expect(
      entry(
        plan({ snapshot, existing: edited, provenance, overwrite: true }),
        "skills/webapp-testing",
      ).status,
    ).toBe("update");
  });

  test("refuses a unit that already exists in v2 with other content and no migration record", () => {
    const existing = new Map([
      ["skills/webapp-testing", new Map([["SKILL.md", Buffer.from("native v2")]])],
    ]);
    const skill = entry(plan({ existing }), "skills/webapp-testing");
    expect(skill.status).toBe("cannot-convert");
    expect(skill.reasons.join()).toMatch(/already exists/);
  });

  test("counts a lost executable bit as a difference", () => {
    const script = markExecutable(Buffer.from("#!/bin/sh\n"));
    const plain = Buffer.from("#!/bin/sh\n");
    expect(treeDigest(new Map([["run.sh", script]]))).not.toBe(
      treeDigest(new Map([["run.sh", plain]])),
    );
  });

  test("treats identical existing content without a record as unchanged", () => {
    const existing = new Map([["skills/webapp-testing", migrated.get("skills/webapp-testing")!]]);
    expect(entry(plan({ existing }), "skills/webapp-testing").status).toBe("unchanged");
  });

  test("refuses to write a version v2 has already released with other content", () => {
    const skill = entry(
      plan({ tags: new Set(["skills/webapp-testing@2.1.1"]) }),
      "skills/webapp-testing",
    );
    expect(skill.status).toBe("cannot-convert");
    expect(skill.reasons.join()).toMatch(/already released/);
  });

  test("a dependency that exists in v2 keeps its skillset convertible", () => {
    const snapshot = demoLikeSnapshot();
    snapshot.skills[0] = v1Skill("webapp-testing", "2.1.2");
    const existing = new Map([
      ["skills/webapp-testing", new Map([["SKILL.md", Buffer.from("native v2")]])],
    ]);
    const entries = plan({ snapshot, existing });
    expect(entry(entries, "skills/webapp-testing").status).toBe("cannot-convert");
    expect(entry(entries, "skillsets/high-autonomy").status).toBe("create");
  });
});
