/**
 * What a real shell does with the generated script.
 *
 * Every other test in this repo asserts nori's chosen encoding against itself. These are the only
 * ones that can catch a wrong escape, and the stakes are higher here than anywhere else in the
 * codebase: this output is `eval`-ed, and the candidates it offers come from directory names
 * nothing validates.
 *
 * A missing shell is a hard failure rather than a skip. v1's zsh script was never once
 * syntax-checked because its one zsh test skipped itself into permanent green.
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { SHELLS } from "../commands/completion.js";
import { AGENT_NAMES } from "../core/agents.js";
import { packageBinNames } from "../core/pkg.js";
import { runCli, stdoutLines } from "../testing/runCli.js";
import { writeSkillset } from "../testing/skillsets.js";
import { makeTmpHome, type TmpHome } from "../testing/tmpHome.js";
import { HELP_COMMAND, VERBS } from "../testing/verbs.js";

/** The completion function the generated script defines, which a user may also reference. */
const FUNCTION = "_nori_skillsets";

/**
 * Where a shell may look for the programs a completion script runs.
 *
 * Deliberately not the developer's own `PATH`: anyone who has run `npm link` has a real `sks` on
 * it, and a test would then complete against the real `~/.nori`. `/usr/bin` and `/bin` stay,
 * because the hostile-name test needs `touch` to actually be runnable.
 */
const SYSTEM_PATH = "/usr/bin:/bin";

/**
 * Where each shell really is, found once through the developer's own `PATH`.
 *
 * Resolved up front because the scripts under test are then run with a deliberately narrow `PATH`
 * of their own, and the shell binary must not have to be reachable through it.
 */
const SHELL_BINARY: Record<string, string> = Object.fromEntries(
  SHELLS.map((shell) => [
    shell,
    spawnSync("sh", ["-c", `command -v ${shell}`], { encoding: "utf8" }).stdout.trim(),
  ]),
);

const missing = SHELLS.filter((shell) => SHELL_BINARY[shell] === "");
if (missing.length > 0) {
  throw new Error(
    `these tests need ${missing.join(" and ")} installed; install them rather than skipping, ` +
      "because a completion script nothing executes is a completion script nothing checks",
  );
}

let tmp: TmpHome;
let scratch: string;

beforeEach(async () => {
  tmp = await makeTmpHome();
  scratch = await fs.promises.mkdtemp(path.join(os.tmpdir(), "nori-completion-"));
});

afterEach(async () => {
  await tmp.cleanup();
  await fs.promises.rm(scratch, { recursive: true, force: true });
});

/** The script the CLI really prints, written where a shell can source it. */
const scriptFile = async (shell: string): Promise<string> => {
  const result = await runCli(["completion", shell], tmp.env);
  if (result.exitCode !== 0) {
    throw new Error(`completion ${shell} exited ${result.exitCode}: ${result.stderr}`);
  }
  const file = path.join(scratch, `completion.${shell}`);
  await fs.promises.writeFile(file, result.stdout, "utf8");
  return file;
};

/**
 * A directory holding stand-ins for this CLI's bin names, whose `list` prints what a test wants.
 *
 * Answering only to `list`, on stdout, one bare name per line **is** the contract the generated
 * script depends on; the test named for that contract holds the real CLI to it. The heredoc
 * delimiter is quoted, so a name the shell would otherwise expand reaches the completion script
 * exactly as a hostile cache directory would.
 */
const stubCli = async (binNames: Array<string>, listOutput: Array<string>): Promise<string> => {
  // Its own directory each time, so a test that contrasts two PATHs really contrasts them.
  const dir = await fs.promises.mkdtemp(path.join(scratch, "bin-"));
  const body = [
    "#!/bin/sh",
    'if [ "$1" = "list" ]; then',
    "cat <<'NAMES'",
    ...listOutput,
    "NAMES",
    "fi",
    "",
  ].join("\n");
  for (const name of binNames) {
    const file = path.join(dir, name);
    await fs.promises.writeFile(file, body, "utf8");
    await fs.promises.chmod(file, 0o755);
  }
  return dir;
};

const singleQuote = (text: string): string => `'${text.replaceAll("'", `'\\''`)}'`;

const shellEnv = (pathPrefix?: string): NodeJS.ProcessEnv => ({
  ...tmp.env,
  HOME: scratch,
  PATH: pathPrefix === undefined ? SYSTEM_PATH : `${pathPrefix}:${SYSTEM_PATH}`,
});

type Drive = { script: string; words: Array<string>; pathPrefix?: string };

/** Candidates out of a NUL-separated dump, so a candidate containing a newline stays one. */
const parseCandidates = (raw: string): Array<string> =>
  raw.split("\0").filter((candidate) => candidate.length > 0);

const runHarness = (shell: string, harness: string, pathPrefix?: string): Array<string> => {
  const outcome = spawnSync(SHELL_BINARY[shell] as string, ["-f", "-c", harness], {
    encoding: "utf8",
    cwd: scratch,
    env: shellEnv(pathPrefix),
  });
  if (outcome.status !== 0) {
    throw new Error(`the completion function returned ${outcome.status}: ${outcome.stderr}`);
  }
  // A completion function runs in the user's interactive shell; anything it prints there lands on
  // top of their prompt.
  if (outcome.stderr !== "") {
    throw new Error(`the completion function wrote to stderr: ${outcome.stderr}`);
  }
  return parseCandidates(outcome.stdout);
};

/**
 * What bash really offers for a command line, with the cursor on its last word.
 *
 * `words` are bash's words *after* `COMP_WORDBREAKS` splitting, which is why `--agent=claude`
 * has to be passed as three of them; bash splits on `=` and `:` before a completion function ever
 * runs. bash also hands the function the command name, the current word and the previous one as
 * positional arguments, so the harness supplies those too.
 */
const bashCompletions = (drive: Drive): Array<string> => {
  const cword = drive.words.length - 1;
  const previous = cword > 0 ? `"\${COMP_WORDS[${cword - 1}]}"` : '""';
  const harness = [
    `source ${singleQuote(drive.script)}`,
    `COMP_WORDS=(${drive.words.map(singleQuote).join(" ")})`,
    `COMP_CWORD=${cword}`,
    `COMP_LINE=${singleQuote(drive.words.join(" "))}`,
    "COMP_POINT=${#COMP_LINE}",
    "COMPREPLY=()",
    `${FUNCTION} "\${COMP_WORDS[0]}" "\${COMP_WORDS[${cword}]}" ${previous}`,
    "__rc=$?",
    'if [ ${#COMPREPLY[@]} -gt 0 ]; then printf "%s\\0" "${COMPREPLY[@]}"; fi',
    "exit $__rc",
  ].join("\n");
  return runHarness("bash", harness, drive.pathPrefix);
};

/**
 * What zsh really offers for the same line.
 *
 * `compadd` is zsh's documented way for a completion function to offer candidates, so standing in
 * for it is the same kind of seam as reading bash's `COMPREPLY`: everything the script offers has
 * to come through it, after the `--` that makes a candidate beginning with `-` safe.
 */
const zshCompletions = (drive: Drive): Array<string> => {
  const cword = drive.words.length;
  const harness = [
    // Stand-ins for the two pieces of the completion system the script talks to. `compdef` is
    // only reached because sourcing is not autoloading; `compadd` is where every candidate goes.
    "compdef() { :; }",
    `source ${singleQuote(drive.script)}`,
    "compadd() { local seen=0 arg",
    '  for arg in "$@"; do',
    '    if (( seen )); then printf "%s\\0" "$arg"; continue; fi',
    '    [[ $arg == "--" ]] && seen=1',
    "  done",
    "}",
    "_files() { :; }",
    `words=(${drive.words.map(singleQuote).join(" ")})`,
    `CURRENT=${cword}`,
    FUNCTION,
    "exit $?",
  ].join("\n");
  return runHarness("zsh", harness, drive.pathPrefix);
};

const DRIVERS: Array<[string, (drive: Drive) => Array<string>]> = [
  ["bash", bashCompletions],
  ["zsh", zshCompletions],
];

describe.each([...SHELLS])("the generated %s script", (shell) => {
  test("parses as a script that shell will accept", async () => {
    const file = await scriptFile(shell);

    const outcome = spawnSync(SHELL_BINARY[shell] as string, ["-n", file], { encoding: "utf8" });

    expect(outcome.stderr).toBe("");
    expect(outcome.status).toBe(0);
  });

  test("defines the completion function once sourced", async () => {
    // `-n` alone is happy with an empty file, so this is the half that proves there is a script.
    const file = await scriptFile(shell);

    const outcome = spawnSync(
      SHELL_BINARY[shell] as string,
      [
        "-c",
        // `compdef` is what the zsh script calls when it is sourced rather than autoloaded, and it
        // does not exist until `compinit` has run; standing in for it keeps this test about the
        // function being defined.
        `compdef() { :; }; source ${singleQuote(file)}; typeset -f ${FUNCTION} >/dev/null && echo defined`,
      ],
      { encoding: "utf8", env: shellEnv() },
    );

    expect(outcome.stdout.trim()).toBe("defined");
  });
});

describe("registering the completion", () => {
  test("attaches the function to every name the package installs", async () => {
    // Three bins share one script. v1 registered all three and then hardcoded one of them in the
    // callback; forgetting one here is the same dead feature for whoever types the short name.
    const file = await scriptFile("bash");

    for (const bin of packageBinNames()) {
      const outcome = spawnSync(
        SHELL_BINARY.bash as string,
        ["-c", `source ${singleQuote(file)}; complete -p ${bin}`],
        { encoding: "utf8", env: shellEnv() },
      );

      expect(outcome.stdout).toContain(FUNCTION);
    }
  });

  test("hands zsh the function and every name when the script is sourced", async () => {
    // The `eval "$(… completion zsh)"` install path: sourcing has to end in a `compdef` naming all
    // three bins, or the short name a user actually types completes nothing.
    const file = await scriptFile("zsh");

    const outcome = spawnSync(
      SHELL_BINARY.zsh as string,
      ["-f", "-c", `compdef() { print -r -- "$@" }; source ${singleQuote(file)}`],
      { encoding: "utf8", env: shellEnv() },
    );

    expect(outcome.stdout.trim()).toBe(`${FUNCTION} ${packageBinNames().join(" ")}`);
  });

  test("declares itself autoloadable for every name, for zsh's fpath install", async () => {
    // `compinit` reads only the first line to decide whether a file on `$fpath` is a completion.
    // Without this the file is never picked up and `eval` becomes the only way to install it.
    const file = await scriptFile("zsh");

    const firstLine = (await fs.promises.readFile(file, "utf8")).split("\n")[0];

    expect(firstLine).toBe(`#compdef ${packageBinNames().join(" ")}`);
  });
});

describe("the contract the generated script depends on", () => {
  test("the CLI's own list prints exactly the bare names the script parses", async () => {
    // Every test below talks to a stub. This is the one that holds the real thing to the same
    // shape, so a note or a suffix added to `list` cannot pass unnoticed.
    await writeSkillset(tmp, "omega");
    await writeSkillset(tmp, "alpha");

    const result = await runCli(["list"], tmp.env);

    expect(stdoutLines(result)).toEqual(["alpha", "omega"]);
  });
});

describe.each(DRIVERS)("what %s offers", (_shell, completions) => {
  const scriptFor = (): Promise<string> => scriptFile(_shell);

  test("completes a verb from the letters typed so far", async () => {
    const script = await scriptFor();

    expect(completions({ script, words: ["sks", "la"] })).toEqual(["layer"]);
  });

  test("offers exactly the verbs the CLI has, when nothing has been typed yet", async () => {
    // Exact, not "contains": an implementation that dumps the whole tree at every position would
    // pass a containment check, and a verb added later without regenerating would too.
    const script = await scriptFor();

    const candidates = completions({ script, words: ["sks", ""] });

    expect(candidates.sort()).toEqual([...VERBS, HELP_COMMAND].sort());
  });

  test("offers a nested command's own subcommands rather than the top-level verbs", async () => {
    const script = await scriptFor();

    const candidates = completions({ script, words: ["sks", "config", ""] });

    expect(candidates.sort()).toEqual(
      ["add", "get", "list", "remove", "set", "unset", HELP_COMMAND].sort(),
    );
  });

  test("offers the flags of the command reached, not another command's", async () => {
    const script = await scriptFor();

    const candidates = completions({ script, words: ["sks", "edit", "--"] });

    expect(candidates).toContain("--project");
    expect(candidates).not.toContain("--strict");
  });

  test("offers a short flag as well as a long one", async () => {
    const script = await scriptFor();

    const candidates = completions({ script, words: ["sks", "-"] });

    expect(candidates).toContain("-h");
    expect(candidates).toContain("-V");
  });

  test("offers the skillsets the CLI itself reports, in the order it reports them", async () => {
    // Not sorted here: `list` already sorts, and re-sorting would hide a script that shuffles.
    const script = await scriptFor();
    const bin = await stubCli(["sks"], ["omega", "alpha"]);

    const candidates = completions({ script, words: ["sks", "layer", ""], pathPrefix: bin });

    expect(candidates).toEqual(["omega", "alpha"]);
  });

  test("narrows the skillsets it offers to the letters typed so far", async () => {
    const script = await scriptFor();
    const bin = await stubCli(["sks"], ["alpha", "omega"]);

    const candidates = completions({ script, words: ["sks", "layer", "al"], pathPrefix: bin });

    expect(candidates).toEqual(["alpha"]);
  });

  test("keeps offering skillsets for a verb that takes several of them", async () => {
    const script = await scriptFor();
    const bin = await stubCli(["sks"], ["alpha", "omega"]);

    const candidates = completions({
      script,
      words: ["sks", "switch", "alpha", ""],
      pathPrefix: bin,
    });

    expect(candidates.sort()).toEqual(["alpha", "omega"]);
  });

  test("offers nothing where the argument is a name that does not exist yet", async () => {
    // `new` and `layer` both take one `<name>`; only one of them means an existing skillset, so
    // this asserts the difference rather than "nothing anywhere".
    const script = await scriptFor();
    const bin = await stubCli(["sks"], ["alpha", "omega"]);

    const forNew = completions({ script, words: ["sks", "new", ""], pathPrefix: bin });
    const forLayer = completions({ script, words: ["sks", "layer", ""], pathPrefix: bin });

    expect(forNew).toEqual([]);
    expect(forLayer.sort()).toEqual(["alpha", "omega"]);
  });

  test("offers the agents a target flag accepts", async () => {
    const script = await scriptFor();

    const candidates = completions({ script, words: ["sks", "switch", "--agent", ""] });

    expect(candidates.sort()).toEqual([...AGENT_NAMES].sort());
  });

  test("offers a flag's values when it was written with an equals sign", async () => {
    // The shell splits `--agent=cl` on `=` before the function runs, so these are the three words
    // it really receives.
    const script = await scriptFor();

    const candidates = completions({ script, words: ["sks", "switch", "--agent", "=", "c"] });

    expect(candidates.sort()).toEqual([...AGENT_NAMES].sort());
  });

  test("steps over a flag's value, so the position after it is still the first argument", async () => {
    // `fork <source> <name>` rather than `switch [names...]`: only a verb whose second argument
    // means something else can tell "stepped over the value" from "counted it as an argument".
    const script = await scriptFor();
    const bin = await stubCli(["sks"], ["alpha", "omega"]);

    const candidates = completions({
      script,
      words: ["sks", "fork", "--version", "2.0.0", ""],
      pathPrefix: bin,
    });

    expect(candidates.sort()).toEqual(["alpha", "omega"]);
  });

  test("stops offering subcommands once a word that is not one has been typed", async () => {
    // Otherwise `config bogus <TAB>` keeps offering `get`, `set` and the rest at a position where
    // none of them can appear.
    const script = await scriptFor();

    const atTheVerb = completions({ script, words: ["sks", "config", ""] });
    const past = completions({ script, words: ["sks", "config", "bogus", ""] });

    expect(atTheVerb).toContain("get");
    expect(past).toEqual([]);
  });

  test("offers the shells it can generate for", async () => {
    const script = await scriptFor();

    const candidates = completions({ script, words: ["sks", "completion", ""] });

    expect(candidates.sort()).toEqual([...SHELLS].sort());
  });

  test("offers the commands help can be asked about", async () => {
    const script = await scriptFor();

    const candidates = completions({ script, words: ["sks", "help", ""] });

    expect(candidates.sort()).toEqual([...VERBS, HELP_COMMAND].sort());
  });

  test("asks whichever name it was invoked as, so every bin and every alias works", async () => {
    // A hardcoded `nori-skillsets` here is v1's bug: a user who has only `sks` gets silence.
    const script = await scriptFor();
    const bin = await stubCli(["wobble"], ["alpha"]);

    const candidates = completions({ script, words: ["wobble", "layer", ""], pathPrefix: bin });

    expect(candidates).toEqual(["alpha"]);
  });

  test("offers nothing rather than failing when the CLI cannot be run", async () => {
    const script = await scriptFor();
    const absent = await stubCli(["unrelated"], ["alpha"]);
    const present = await stubCli(["sks"], ["alpha"]);

    // The driver throws on a non-zero return or any stderr, both of which would reach the user's
    // prompt; the paired call proves the empty answer is the missing binary, not the harness.
    const withoutCli = completions({ script, words: ["sks", "layer", ""], pathPrefix: absent });
    const withCli = completions({ script, words: ["sks", "layer", ""], pathPrefix: present });

    expect(withoutCli).toEqual([]);
    expect(withCli).toEqual(["alpha"]);
  });

  test("does not run a command a skillset directory is named after", async () => {
    // The bug class is CVE-2026-25063: `compgen -W` expands its word list, and a cache entry's
    // name is whatever somebody created a directory as.
    const script = await scriptFor();
    const sentinel = path.join(scratch, `EXECUTED-${_shell}`);
    const control = path.join(scratch, `CONTROL-${_shell}`);
    const bin = await stubCli(["sks"], [`$(touch ${sentinel})`]);

    const candidates = completions({ script, words: ["sks", "layer", ""], pathPrefix: bin });

    // The payload has to be live in this environment, or the assertion below proves nothing.
    spawnSync(SHELL_BINARY.bash as string, ["-c", `eval "x=\\$(touch ${control})"`], {
      env: shellEnv(),
    });
    expect(fs.existsSync(control)).toBe(true);
    expect(fs.existsSync(sentinel)).toBe(false);
    expect(candidates).toEqual([`$(touch ${sentinel})`]);
  });

  test("does not turn a skillset named like a glob into the files around it", async () => {
    const script = await scriptFor();
    await fs.promises.writeFile(path.join(scratch, "decoy-file"), "", "utf8");
    const bin = await stubCli(["sks"], ["*"]);

    const candidates = completions({ script, words: ["sks", "layer", ""], pathPrefix: bin });

    expect(candidates).toEqual(["*"]);
  });
});
