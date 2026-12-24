import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { run } from "../cli/run.js";

export type CliResult = {
  exitCode: number;
  stdout: string;
  stderr: string;
};

/**
 * Drives the CLI exactly as the bin entry point does, but captures the streams instead of
 * writing to the real ones. This is the seam every CLI-surface test goes through.
 */
/**
 * A throwaway working directory, so a compile verb run without `--project` lands somewhere
 * disposable.
 *
 * Defaulting to `process.cwd()` would point it at this checkout, which has a real `.claude/skills/`
 * — the first test that forgot the flag would compile into the repository and the next `unlayer --all`
 * would start deleting from it. The containment guard watches `~/.nori` and would not see it.
 */
const throwawayCwd = (): string => fs.mkdtempSync(path.join(os.tmpdir(), "nori-cli-cwd-"));

export const runCli = async (
  argv: Array<string>,
  env: NodeJS.ProcessEnv,
  /** The working directory to run from, for the tests that are about a relative path. */
  cwd: string = throwawayCwd(),
): Promise<CliResult> => {
  let stdout = "";
  let stderr = "";
  const exitCode = await run(argv, {
    out: (s) => {
      stdout += s;
    },
    err: (s) => {
      stderr += s;
    },
    env,
    cwd,
  });
  return { exitCode, stdout, stderr };
};

/** Non-empty stdout lines, which is how an agent or a completion script would parse output. */
export const stdoutLines = (result: CliResult): Array<string> =>
  result.stdout.split("\n").filter((line) => line.length > 0);
