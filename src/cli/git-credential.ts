#!/usr/bin/env node
import { getGitCredential } from "../core/gitCredential.js";

const main = async (): Promise<void> => {
  const args = process.argv.slice(2);
  if (args.length !== 5 || args[0] !== "--registrar" || args[2] !== "--url") {
    process.exitCode = 1;
    return;
  }
  const operation = args[4];
  if (operation === "store" || operation === "erase") return;
  if (operation !== "get") {
    process.exitCode = 1;
    return;
  }
  let input = "";
  for await (const chunk of process.stdin) {
    input += String(chunk);
    if (input.length > 65536) {
      process.exitCode = 1;
      return;
    }
  }
  process.stdout.write(await getGitCredential(input, { registrar: args[1]!, url: args[3]! }));
};

main().catch(() => {
  // Credential protocol failures must not reveal stored secrets or input values.
  process.exitCode = 1;
});
