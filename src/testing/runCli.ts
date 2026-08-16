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
export const runCli = async (argv: Array<string>, env: NodeJS.ProcessEnv): Promise<CliResult> => {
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
  });
  return { exitCode, stdout, stderr };
};

/** Non-empty stdout lines, which is how an agent or a completion script would parse output. */
export const stdoutLines = (result: CliResult): Array<string> =>
  result.stdout.split("\n").filter((line) => line.length > 0);
