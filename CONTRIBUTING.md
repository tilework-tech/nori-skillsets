# Contributing

Outside contributions start as writing, not code. You can send three kinds, each as a
[GitHub issue](https://github.com/tilework-tech/nori-skillsets/issues/new/choose):

- **Bug reports:** something in `sks` doesn't work the way it should.
- **Feature requests:** a problem `sks` could solve for you.
- **Prompt requests:** the prompt you would give a coding agent to make a change, with how to tell
  it worked. A maintainer runs it, reviews the result, and lands it.

We do not accept code pull requests from outside the team. If you open one, we treat its title and
description as a written request.

Before you write one, check [open issues](https://github.com/tilework-tech/nori-skillsets/issues) for the same idea.

## Report a bug

Include enough for someone else to see the bug on their own machine:

- **Version:** the output of `sks --version`.
- **Platform:** OS and architecture, and how you installed (`curl` or `npm`).
- **Agents:** which agents you compile for, for example `claude-code` or `codex`.
- **Steps:** numbered, starting from an empty folder.
- **Expected and actual:** what you thought would happen and what did.

Remove anything private first: names, email addresses, tokens, repository URLs, and skill content
from your own projects. A small sample skillset is best.

## Request a feature

Say what you are trying to do, not only the change you want. We may solve the problem a different
way. Include the task, what gets in the way today, and the behavior you would like, from the
outside.

## Send a prompt request

Include:

- **The prompt:** exactly what you would type into your agent, for an agent with this repository
  checked out.
- **Why:** the problem it solves.
- **Done when:** how a reviewer can check the result, such as a command to run or a test that
  should pass.
- **What you tried:** if you ran it yourself, which agent and model, and what came out.

Maintainers may run your prompt as written, change it, or answer in the issue with what they did
instead.

## Development

For maintainers. Requires Node 20.10 or later.

```sh
npm install
npm test        # builds, then runs vitest
npm run lint    # tsc, eslint, prettier
npm run format  # fix formatting
```

Run your local build with `node dist/cli/bin.js <command>`.
