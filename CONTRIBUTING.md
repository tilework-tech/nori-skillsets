# Contributing

Bug reports and feature requests are welcome as
[GitHub issues](https://github.com/tilework-tech/nori-skillsets/issues). Say what you were trying
to do, what happened, and which agent you compile for (for example `claude-code` or `codex`).

## Development

Requires Node 20.10 or later.

```sh
npm install
npm test        # builds, then runs vitest
npm run lint    # tsc, eslint, prettier
npm run format  # fix formatting
```

Run your local build with `node dist/cli/bin.js <command>`.

## Pull requests

- Keep each pull request to one change, with a test for any behavior it adds or fixes.
- `npm test` and `npm run lint` must pass.
- Update the `docs.md` next to the code you change.

By contributing, you agree that your contribution is licensed under [Apache-2.0](LICENSE).
