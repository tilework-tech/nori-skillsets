/**
 * The generator, on its own.
 *
 * The assertions on the emitted text here are smoke checks and security invariants; what the
 * script actually *does* is pinned by `src/cli/completionShell.test.ts`, which runs it under a
 * real bash and a real zsh.
 */

import { describe, expect, test } from "vitest";

import {
  SHELLS,
  completionScript,
  unmappedValues,
  type CommandNode,
  type CompletionResult,
} from "./completion.js";
// The drift test has to ask the real CLI what it registers; nothing else here crosses the layer.
import { describeProgram } from "../cli/commandTree.js";
import { buildProgram } from "../cli/run.js";
import { VERBS } from "../testing/verbs.js";

/** Unwraps a generated script, failing the test with the reason it was refused. */
const generated = (result: CompletionResult) => {
  if (!result.ok) {
    throw new Error(`expected a script, got ${result.code}: ${result.message}`);
  }
  return result;
};

/** Unwraps a refusal, failing the test if a script was unexpectedly produced. */
const refused = (result: CompletionResult) => {
  if (result.ok) {
    throw new Error(`expected a refusal, but it produced ${result.script.length} characters`);
  }
  return result;
};

/** The tree the CLI actually registers, which is what the shipped script is generated from. */
const realTree = (): CommandNode =>
  describeProgram(
    buildProgram({ out: () => {}, err: () => {}, env: {}, cwd: "/nonexistent" }, () => {}),
  );

/** A small tree with names that appear nowhere in this CLI, so a hardcoded list cannot pass. */
const inventedTree = (): CommandNode => ({
  path: "",
  name: "widget",
  description: "manage widgets",
  args: [],
  options: [{ long: "--json", description: "json", takesValue: false }],
  subcommands: [
    {
      path: "polish",
      name: "polish",
      description: "polish a widget",
      args: [{ name: "target", variadic: false }],
      options: [
        { long: "--grit", description: "how coarse", takesValue: true },
        { long: "--dry", description: "no-op", takesValue: false },
      ],
      subcommands: [],
    },
    {
      path: "crate",
      name: "crate",
      description: "crate widgets",
      args: [],
      options: [],
      subcommands: [
        {
          path: "crate seal",
          name: "seal",
          description: "seal a crate",
          args: [],
          options: [],
          subcommands: [],
        },
      ],
    },
  ],
});

const invented = (shell: string, tree: CommandNode = inventedTree()): CompletionResult =>
  completionScript({ shell, tree, binNames: ["widget", "wg"], version: "9.9.9" });

const script = (shell: string, tree?: CommandNode): string =>
  generated(invented(shell, tree)).script;

describe.each([...SHELLS])("the %s script", (shell) => {
  test("offers every command the tree carries, at every depth", () => {
    const text = script(shell);

    expect(text).toContain("polish");
    expect(text).toContain("crate");
    expect(text).toContain("seal");
  });

  test("offers every flag the tree carries", () => {
    const text = script(shell);

    expect(text).toContain("--grit");
    expect(text).toContain("--dry");
  });

  test("registers every name the package installs, so one script serves all of them", () => {
    const text = script(shell);

    expect(text).toContain("wg");
  });

  test("names its function after the package rather than after nori", () => {
    // The three bins share one script; the function name has to come from the package it was
    // generated for, or two such scripts sourced together would collide.
    const text = script(shell);

    expect(text).toContain("_widget");
    expect(text).not.toContain("_nori_skillsets");
  });

  test("says which version it came from and how to replace it", () => {
    // A generated script is a snapshot. A reader who upgrades has to be able to see that.
    const text = script(shell);

    expect(text).toContain("9.9.9");
    expect(text).toContain(`widget completion ${shell}`);
  });

  test("carries the tree it was given and nothing from any other", () => {
    // The whole point of deriving from the tree: a verb this CLI happens to have must not leak
    // into a script generated for something else.
    const text = script(shell);

    expect(text).toContain("polish");
    expect(text).not.toContain("unlayer");
  });

  test("asks the command as it was invoked for skillset names, never a fixed name", () => {
    // Three bins point at one script, and a user may alias it again. A literal name breaks both,
    // and breaks a build that is not on PATH.
    const text = script(shell, realTree());

    expect(text).toContain("unlayer");
    expect(text).not.toMatch(/\bnori-skillsets\s+list\b/);
  });

  test("never puts a candidate through anything the shell would expand", () => {
    // `compgen -W` runs command substitution on its word list (CVE-2026-25063), and skillset
    // candidates come from unvalidated directory names. `eval` is the same hazard by another name.
    const text = script(shell, realTree());

    expect(text).toContain("unlayer");
    expect(text).not.toMatch(/\bcompgen\b[^\n]*-W/);
    expect(text).not.toMatch(/\beval\b/);
  });

  test("ends without a trailing newline, so the reporting layer adds exactly one", () => {
    const text = script(shell);

    expect(text.split("\n").length).toBeGreaterThan(1);
    expect(text.endsWith("\n")).toBe(false);
  });

  test("says how to install what it just printed, naming a mechanism and the command", () => {
    const result = generated(invented(shell));

    expect(result.install).toContain(`widget completion ${shell}`);
    expect(result.install).toMatch(/eval|source|>/);
  });
});

describe("choosing a shell", () => {
  test("refuses one it cannot generate for", () => {
    const result = refused(invented("fish"));

    expect(result.code).toBe("UNKNOWN_SHELL");
    expect(result.usage).toBe(true);
  });

  test("names every shell it does generate, so the reader need not guess", () => {
    const result = refused(invented("fish"));

    for (const supported of SHELLS) {
      expect(result.message).toContain(supported);
    }
  });

  test("suggests the shell a near miss probably meant", () => {
    const result = refused(invented("zshh"));

    expect(result.suggestions).toContain("zsh");
  });

  test("suggests nothing for a shell that resembles none of them", () => {
    const result = refused(invented("powershell"));

    expect(result.suggestions).toEqual([]);
  });
});

describe("keeping the value tables in step with the CLI", () => {
  test("accounts for every command, argument slot and value-taking flag the CLI registers", () => {
    // v1's completion did not fail because it had a hand-written table; it failed because nothing
    // noticed the table drifting from the tree. This is that notice — and the first assertion is
    // what stops it reporting "no drift" against a tree it never actually read.
    const tree = realTree();

    expect(tree.subcommands.map((child) => child.name)).toEqual(expect.arrayContaining(VERBS));
    expect(unmappedValues(tree)).toEqual([]);
  });

  test("reports the unaccounted-for slots of a tree it has never seen, and only those", () => {
    // Proves the check reads the tree rather than a list of names it already knows, and that its
    // silence above means "accounted for" rather than "never looked".
    const unmapped = unmappedValues(inventedTree()).join("\n");

    expect(unmapped).toContain("polish");
    expect(unmapped).toContain("--grit");
    // `crate seal` takes no argument and no value-taking flag, so there is nothing to account for.
    expect(unmapped).not.toContain("seal");
  });
});
