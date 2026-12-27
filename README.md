# Nori Skillsets

Keep your coding-agent skills, subagents, and instructions in one Git repository, and compile
them into Claude Code, Codex, Antigtavity, Cursor, and many other agents with one command.

[Nori](https://noriagentic.com) is a cloud coding agent platform for teams.
[Jiro](https://jiro.bot), Nori’s hosted AI engineer, follows your team’s instructions
when it picks up a task in Slack and opens a pull request.

```sh
curl -fsSL https://cli.noriskillsets.dev/install.sh | sh
```

Requires Git and Node 20.10 or newer. `npm install -g @noriagentic/skillsets` also works
(or `nori-skillsets@next`; plain `nori-skillsets` is still the v1 CLI).
`sks`, `nori-skillset`, and `nori-skillsets` are the same command.

## Quickstart

```sh
sks config set repository --value https://github.com/you/skillsets.git
sks config set agents --value claude --value codex --value antigravity
sks layer team
```

Run `layer` in your project folder. It fetches the latest release of `skillsets/team` and writes its skills, subagents, and
instructions into each agent's own folders. `sks status` shows what was applied;
`sks unlayer --all` removes only what nori-skillsets wrote.

Already have agent configuration in a project? `sks init` captures it as a skillset; see
[Adopt existing configuration](docs/guide.md#adopt-existing-configuration).

## Supported agents

Claude Code, Codex, Cursor, Antigravity, Gemini CLI, GitHub Copilot, Goose, OpenCode,
Kimi, Pi, and many more.

## Learn more

- [Guide](docs/guide.md): commands, layering, authoring, and releases
- [Migrating from v1](MIGRATING-FROM-V1.md)
- [Architecture](docs.md)

Nori Skillsets is licensed under [Apache-2.0](LICENSE).
