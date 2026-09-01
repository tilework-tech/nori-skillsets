import { Command } from "commander";
import { describe, expect, test } from "vitest";

import { describeProgram } from "./commandTree.js";
import { type CommandNode } from "../commands/completion.js";

/** A program shaped like the real one: a version flag, a nested command, and a hidden one. */
const program = (): Command => {
  const root = new Command();
  root
    .name("widget")
    .description("manage widgets")
    .version("9.9.9", "-V, --version")
    .option("--json", "machine-readable output")
    .exitOverride()
    .configureOutput({ writeOut: () => {}, writeErr: () => {} });
  root
    .command("polish")
    .description("polish a widget")
    .argument("<target>", "what to polish")
    .argument("[extras...]", "anything else")
    .option("--grit <level>", "how coarse")
    .option("--dry", "no-op")
    .action(() => {});
  const crate = root.command("crate").description("crate widgets");
  crate.command("seal").description("seal a crate");
  root.command("scrap", { hidden: true }).description("not for public use");
  return root;
};

const named = (tree: CommandNode, path: string): CommandNode => {
  const find = (node: CommandNode): CommandNode | undefined =>
    node.path === path ? node : node.subcommands.map(find).find((found) => found !== undefined);
  const found = find(tree);
  if (found === undefined) {
    throw new Error(`no command at ${JSON.stringify(path)} in the tree`);
  }
  return found;
};

const longs = (node: CommandNode): Array<string | undefined> =>
  node.options.map((option) => option.long);

describe("reading the commands a program registers", () => {
  test("finds a command nested below another one", () => {
    const tree = describeProgram(program());

    expect(named(tree, "crate seal").description).toBe("seal a crate");
  });

  test("addresses a nested command by the words a user would type to reach it", () => {
    const tree = describeProgram(program());

    expect(
      tree.subcommands
        .flatMap((child) => child.subcommands)
        .map((leaf) => leaf.path)
        .sort(),
    ).toEqual(["crate help", "crate seal"]);
  });

  test("leaves out a command the CLI hides, while keeping the ones beside it", () => {
    const tree = describeProgram(program());

    const names = tree.subcommands.map((child) => child.name);
    expect(names).toContain("polish");
    expect(names).toContain("crate");
    expect(names).not.toContain("scrap");
  });

  test("includes help wherever commander answers it, which is under every parent", () => {
    // Commander materialises `help` and `--help` only when help is rendered, so reading the raw
    // arrays loses both — and it adds a `help` under any command that has subcommands.
    const tree = describeProgram(program());

    expect(tree.subcommands.map((child) => child.name)).toContain("help");
    expect(named(tree, "crate").subcommands.map((child) => child.name)).toContain("help");
    expect(longs(tree)).toContain("--help");
  });

  test("leaves the program able to parse, since the tree is read from the live one", () => {
    // `completion` describes the program it is registered on, mid-parse. Reading it must not be
    // what breaks the run.
    const root = program();
    let ran = false;
    root.command("go").action(() => {
      ran = true;
    });

    describeProgram(root);
    root.parse(["go"], { from: "user" });

    expect(ran).toBe(true);
  });
});

describe("reading the flags and arguments a command takes", () => {
  test("distinguishes a flag that needs a value from one that does not", () => {
    // The walk feeds a script that must know whether to step over the next word.
    const polish = named(describeProgram(program()), "polish");

    const grit = polish.options.find((option) => option.long === "--grit");
    const dry = polish.options.find((option) => option.long === "--dry");
    expect(grit?.takesValue).toBe(true);
    expect(dry?.takesValue).toBe(false);
  });

  test("reports the short spelling of a flag that has one", () => {
    const tree = describeProgram(program());

    expect(tree.options.map((option) => option.short)).toEqual(
      expect.arrayContaining(["-V", "-h"]),
    );
  });

  test("reports a flag the root declares for itself", () => {
    const tree = describeProgram(program());

    expect(longs(tree)).toContain("--json");
  });

  test("reports arguments in the order they are typed, marking the one that repeats", () => {
    // The repeating one claims every later position, which is what makes `switch a b c` complete.
    const polish = named(describeProgram(program()), "polish");

    expect(polish.args).toEqual([
      { name: "target", variadic: false },
      { name: "extras", variadic: true },
    ]);
  });

  test("keeps a subcommand's own flags separate from another subcommand's", () => {
    const tree = describeProgram(program());

    expect(longs(named(tree, "crate"))).toEqual(["--help"]);
  });
});
