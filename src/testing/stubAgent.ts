/**
 * A program that stands in for a coding agent.
 *
 * Not a mock. It is a real executable, on no `PATH`, spawned by the real spawn code, whose stdout
 * the real parser drains — the only thing it replaces is the model. That matters here more than
 * anywhere else in the suite, because the whole subject of these tests is what happens between two
 * processes: argument quoting, stream separation, exit codes, and a kill that has to reach a child
 * of the child.
 *
 * `sh` rather than node, so a stub that has to outlive a timeout costs nothing to start.
 */

import fs from "node:fs/promises";
import path from "node:path";

/**
 * Writes an executable stub and returns its path.
 *
 * `body` is shell, and runs with the stub's own arguments in `"$@"`.
 */
export const writeStubAgent = async (dir: string, name: string, body: string): Promise<string> => {
  await fs.mkdir(dir, { recursive: true });
  const file = path.join(dir, name);
  await fs.writeFile(file, `#!/bin/sh\n${body}\n`, "utf8");
  await fs.chmod(file, 0o755);
  return file;
};

/**
 * A stub that prints `text` on stdout and nothing else, which is the shape of a successful run.
 *
 * The heredoc delimiter carries a nonce, because a payload containing the delimiter on a line of
 * its own would otherwise truncate the stub's output and quietly turn the test into a different
 * one. The delimiter is quoted, so a payload the shell would expand reaches stdout verbatim.
 */
let nonce = 0;
export const printingStub = (text: string): string => {
  const marker = `NORI_AGENT_OUTPUT_${(nonce += 1)}`;
  return `cat <<'${marker}'\n${text}\n${marker}`;
};

/**
 * Claude Code's `--output-format json` envelope, in the shape a real one has.
 *
 * Verified against `claude` 2.1.233. `subtype` stays `"success"` even when `is_error` is true —
 * that is the vendor's real behaviour on an unauthenticated run, and the reason nothing may branch
 * on `subtype`. If a future version renames a field here, every test still passes and the feature
 * is broken in the field; that is the standing cost of a recorded fake.
 */
export const claudeEnvelope = (result: string, options: { isError?: boolean } = {}): string =>
  JSON.stringify({
    type: "result",
    subtype: "success",
    is_error: options.isError === true,
    duration_ms: 12,
    num_turns: 1,
    result,
    session_id: "00000000-0000-0000-0000-000000000000",
    total_cost_usd: 0,
  });

/**
 * `codex exec --json`'s JSONL stream, carrying one agent message per entry in `texts`.
 *
 * Verified against `codex-cli` 0.144.1. An item that is not an agent message sits both before and
 * *after* the messages, because the trailing one is what separates "the last agent message" from
 * "the last item", and only the first ordering is safe to read `.text` from.
 */
export const codexStream = (texts: ReadonlyArray<string>): string =>
  [
    JSON.stringify({ type: "thread.started", thread_id: "t1" }),
    JSON.stringify({ type: "turn.started" }),
    JSON.stringify({ type: "item.completed", item: { id: "r1", type: "reasoning" } }),
    ...texts.map((text, index) =>
      JSON.stringify({
        type: "item.completed",
        item: { id: `m${index}`, type: "agent_message", text },
      }),
    ),
    JSON.stringify({
      type: "item.completed",
      item: { id: "c1", type: "command_execution", command: "ls" },
    }),
    JSON.stringify({ type: "turn.completed", usage: { input_tokens: 1, output_tokens: 1 } }),
  ].join("\n");
