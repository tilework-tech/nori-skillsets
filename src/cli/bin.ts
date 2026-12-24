#!/usr/bin/env node
import { run } from "./run.js";

// `process.exitCode` rather than `process.exit`, which can truncate piped stdout.
process.exitCode = await run(process.argv.slice(2), {
  out: (text) => process.stdout.write(text),
  err: (text) => process.stderr.write(text),
  env: process.env,
  cwd: process.cwd(),
});
