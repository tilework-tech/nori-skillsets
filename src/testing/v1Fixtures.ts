/**
 * v1 registrar packages shaped like real org data (taken from the demo org's v1 registrar in
 * December 2026, contents shortened): what `GET /api/<kind>/<name>/tarball/<name>-<v>.tgz` unpacks
 * to, and the version its packument names as `dist-tags.latest`.
 */

import type { V1Package, V1Snapshot } from "../core/migrateV1.js";

type Contents = Record<string, string | Buffer>;

const files = (contents: Contents): Map<string, Buffer> =>
  new Map(
    Object.entries(contents).map(([name, value]) => [
      name,
      Buffer.isBuffer(value) ? value : Buffer.from(value, "utf8"),
    ]),
  );

export const v1Package = (
  kind: V1Package["kind"],
  name: string,
  version: string,
  contents: Contents,
  sha = `sha-${name}-${version}`,
): V1Package => ({ kind, name, version, sha, files: files(contents), skipped: [] });

const json = (value: unknown): string => JSON.stringify(value, null, 2);

export const skillMd = (name: string, body = "Body.\n"): string =>
  `---\nname: ${name}\ndescription: Use when testing ${name}.\n---\n\n${body}`;

export const subagentMd = (name: string): string =>
  `---\nname: ${name}\ndescription: ${name} agent\ntools: Read, Grep\nmodel: inherit\n---\n\nYou are ${name}.\n`;

/** A shared skill as the v1 registrar stores it: manifest with server-set `registryURL`. */
export const v1Skill = (name: string, version: string, extra: Contents = {}): V1Package =>
  v1Package("skill", name, version, {
    "nori.json": json({
      name,
      version,
      type: "skill",
      description: `Use when testing ${name}.`,
      registryURL: "https://acme.noriskillsets.dev",
    }),
    "SKILL.md": skillMd(name),
    ...extra,
  });

export const v1Subagent = (name: string, version: string): V1Package =>
  v1Package("subagent", name, version, {
    "nori.json": json({
      name,
      version,
      type: "subagent",
      description: `${name} agent`,
      registryURL: "http://acme.noriskillsets.dev",
    }),
    "SUBAGENT.md": subagentMd(name),
  });

export const v1SkillsetManifest = (
  name: string,
  version: string,
  extra: Record<string, unknown> = {},
): string =>
  json({
    name,
    version,
    type: "skillset",
    description: "Change note written as the description",
    slashcommands: [],
    registryURL: "https://acme.noriskillsets.dev",
    ...extra,
  });

/** The org's whole v1 registry: the shapes every org skillset in the demo org takes. */
export const demoLikeSnapshot = (): V1Snapshot => ({
  skills: [
    v1Skill("webapp-testing", "2.1.1"),
    v1Skill("nori-design", "4.0.3"),
    v1Skill("remote-browser-cdp-kvm", "2.2.1", {
      "package.json": '{"name":"bcdp"}',
      "scripts/bcdp.mjs": "console.log(1)\n",
      "assets/logo.png": Buffer.from([137, 80, 78, 71, 0, 255]),
    }),
    v1Skill("making-feature-showcases", "1.0.9"),
    v1Skill("organizing-work-into-linear", "1.0.2"),
  ],
  subagents: [
    v1Subagent("nori-code-reviewer", "2.1.1"),
    v1Subagent("nori-web-researcher", "2.1.1"),
  ],
  skillsets: [
    // Dependencies by reference, a stale skills.json, docs files, and slash commands.
    v1Package("skillset", "high-autonomy", "2.0.21", {
      "nori.json": v1SkillsetManifest("high-autonomy", "2.0.21", {
        dependencies: {
          skills: { "webapp-testing": "2.1.1", "nori-design": "3.0.0" },
          subagents: { "nori-code-reviewer": "2.1.1" },
        },
        slashcommands: [{ command: "nori-init-docs", description: "Initialize docs" }],
      }),
      "AGENTS.md": "# High autonomy\n\nSkills live in {{skills_dir}}. Ping {{slack}}.\n",
      "README.md": "# readme\n",
      "docs.md": "# docs\n",
      "skills.json": '{ "webapp-testing": "*" }',
      "slashcommands/nori-init-docs.md": "---\ndescription: Initialize docs\n---\nDo it.\n",
    }),
    // Inline skills and subagents, each carrying an `inlined-*` nori.json.
    v1Package("skillset", "default-agent", "0.0.3", {
      "nori.json": v1SkillsetManifest("default-agent", "0.0.3", {
        dependencies: { skills: {}, subagents: {} },
      }),
      "AGENTS.md": "# Default\n",
      "skills/getting-access/SKILL.md": skillMd("getting-access"),
      "skills/getting-access/nori.json": json({ type: "inlined-skill" }),
      "subagents/nori-task-runner/SUBAGENT.md": subagentMd("nori-task-runner"),
      "subagents/nori-task-runner/nori.json": json({ type: "inlined-subagent" }),
    }),
    // Flat subagent files and v1-only profile metadata.
    v1Package("skillset", "researcher", "1.0.28", {
      "nori.json": v1SkillsetManifest("researcher", "1.0.28", {
        dependencies: { skills: { "webapp-testing": "2.1.1" }, subagents: {} },
      }),
      "CLAUDE.md": "# Researcher\n",
      "profile.json": json({ name: "researcher", mixins: { base: {} } }),
      "subagents/nori-codebase-locator.md": subagentMd("nori-codebase-locator"),
    }),
    // Inline copies named like shared skills: one identical to the shared latest, one edited,
    // and one materialized dependency copy that still carries its registry manifest.
    v1Package("skillset", "growth-ops", "1.0.75", {
      "nori.json": v1SkillsetManifest("growth-ops", "1.0.75", { dependencies: { skills: {} } }),
      "AGENTS.md": "# Growth\n",
      "skills/making-feature-showcases/SKILL.md": skillMd("making-feature-showcases"),
      "skills/making-feature-showcases/nori.json": json({
        name: "making-feature-showcases",
        version: "1.0.0",
        type: "inlined-skill",
      }),
      "skills/organizing-work-into-linear/SKILL.md": skillMd(
        "organizing-work-into-linear",
        "Edited for growth.\n",
      ),
      "skills/organizing-work-into-linear/nori.json": json({ type: "inlined-skill" }),
      "skills/nori-design/SKILL.md": skillMd("nori-design"),
      "skills/nori-design/nori.json": json({
        name: "nori-design",
        version: "4.0.3",
        type: "skill",
        registryURL: "https://acme.noriskillsets.dev",
      }),
    }),
    // Skills only, no instructions.
    v1Package("skillset", "video-editor", "1.0.1", {
      "nori.json": v1SkillsetManifest("video-editor", "1.0.1", {
        dependencies: { skills: { "remote-browser-cdp-kvm": "*" } },
      }),
    }),
    // Cannot convert: MCP servers have no v2 equivalent.
    v1Package("skillset", "with-mcp", "1.0.0", {
      "nori.json": v1SkillsetManifest("with-mcp", "1.0.0"),
      "AGENTS.md": "# mcp\n",
      "mcp/linear.json": '{"command":"linear"}',
    }),
    // Cannot convert: depends on a skill the org's registry does not have.
    v1Package("skillset", "dangling", "1.0.0", {
      "nori.json": v1SkillsetManifest("dangling", "1.0.0", {
        dependencies: { skills: { "not-in-this-org": "1.0.0" } },
      }),
      "AGENTS.md": "# dangling\n",
    }),
    // Central tier: never migrated by an org.
    v1Package("skillset", "sessions-platform", "3.0.0", {
      "nori.json": v1SkillsetManifest("sessions-platform", "3.0.0"),
      "AGENTS.md": "# platform\n",
    }),
  ],
});
