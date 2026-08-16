import { describe, expect, test } from "vitest";

import { parseBlocks, spliceBlocks } from "./blocks.js";

const BEGIN_ALPHA = "<!-- BEGIN NORI MANAGED BLOCK: alpha -->";
const END_ALPHA = "<!-- END NORI MANAGED BLOCK: alpha -->";
const BEGIN_BETA = "<!-- BEGIN NORI MANAGED BLOCK: beta -->";
const END_BETA = "<!-- END NORI MANAGED BLOCK: beta -->";

/** The text of a spliced file, or a thrown error naming why the splice was refused. */
const spliced = (
  text: string,
  desired: Array<{ name: string; body: string }>,
  style: "html" | "hash" = "html",
): string => {
  const result = spliceBlocks(text, desired, style, "CLAUDE.md");
  if (!result.ok) {
    throw new Error(`expected a splice, got ${result.code}: ${result.message}`);
  }
  return result.text;
};

/** The failure a splice was refused with, or a thrown error if it unexpectedly succeeded. */
const refusal = (
  text: string,
  desired: Array<{ name: string; body: string }>,
  style: "html" | "hash" = "html",
): { code: string; message: string } => {
  const result = spliceBlocks(text, desired, style, "CLAUDE.md");
  if (result.ok) {
    throw new Error(`expected a refusal, got:\n${result.text}`);
  }
  return { code: result.code, message: result.message };
};

describe("writing a region into a file that has none", () => {
  test("puts the block at the end, after everything already there", () => {
    expect(spliced("pre\n", [{ name: "alpha", body: "hello" }])).toBe(
      `pre\n\n${BEGIN_ALPHA}\nhello\n${END_ALPHA}\n`,
    );
  });

  test("writes a region into an empty file without a leading blank line", () => {
    expect(spliced("", [{ name: "alpha", body: "hello" }])).toBe(
      `${BEGIN_ALPHA}\nhello\n${END_ALPHA}\n`,
    );
  });

  test("does not glue itself onto a last line that has no newline of its own", () => {
    expect(spliced("pre", [{ name: "alpha", body: "hello" }])).toBe(
      `pre\n\n${BEGIN_ALPHA}\nhello\n${END_ALPHA}\n`,
    );
  });

  test("keeps a body that is several lines long intact", () => {
    expect(spliced("", [{ name: "alpha", body: "one\ntwo\nthree" }])).toBe(
      `${BEGIN_ALPHA}\none\ntwo\nthree\n${END_ALPHA}\n`,
    );
  });

  test("writes a block with an empty body as two adjacent sentinels", () => {
    expect(spliced("", [{ name: "alpha", body: "" }])).toBe(`${BEGIN_ALPHA}\n${END_ALPHA}\n`);
  });

  test("uses hash comments where the file has no markdown to hide them in", () => {
    expect(spliced("node_modules/\n", [{ name: "alpha", body: ".claude/skills/" }], "hash")).toBe(
      "node_modules/\n\n# BEGIN NORI MANAGED BLOCK: alpha\n.claude/skills/\n" +
        "# END NORI MANAGED BLOCK: alpha\n",
    );
  });
});

describe("rewriting a region that is already there", () => {
  test("replaces the body and leaves the text around it byte for byte", () => {
    const before = `pre\n\n${BEGIN_ALPHA}\nold\n${END_ALPHA}\n\npost\n`;

    expect(spliced(before, [{ name: "alpha", body: "new" }])).toBe(
      `pre\n\n${BEGIN_ALPHA}\nnew\n${END_ALPHA}\n\npost\n`,
    );
  });

  test("does not append a second copy when the region is already present", () => {
    const once = spliced("pre\n", [{ name: "alpha", body: "hello" }]);

    const twice = spliced(once, [{ name: "alpha", body: "hello" }]);

    expect(twice).toBe(once);
  });

  test("keeps the region where it is rather than moving it to the end", () => {
    const before = `${BEGIN_ALPHA}\nold\n${END_ALPHA}\n\ntrailing user prose\n`;

    expect(spliced(before, [{ name: "alpha", body: "new" }])).toBe(
      `${BEGIN_ALPHA}\nnew\n${END_ALPHA}\n\ntrailing user prose\n`,
    );
  });
});

describe("ordering across layers", () => {
  test("writes the layers in the order they were given", () => {
    expect(
      spliced("", [
        { name: "alpha", body: "a" },
        { name: "beta", body: "b" },
      ]),
    ).toBe(`${BEGIN_ALPHA}\na\n${END_ALPHA}\n${BEGIN_BETA}\nb\n${END_BETA}\n`);
  });

  test("reorders blocks already on disk rather than leaving them in their old order", () => {
    // Order carries meaning here: later text wins on recency, so a stack whose order silently
    // survives a reorder would compile to different instructions than the one the user asked for.
    const before = spliced("", [
      { name: "alpha", body: "a" },
      { name: "beta", body: "b" },
    ]);

    const after = spliced(before, [
      { name: "beta", body: "b" },
      { name: "alpha", body: "a" },
    ]);

    expect(after).toBe(`${BEGIN_BETA}\nb\n${END_BETA}\n${BEGIN_ALPHA}\na\n${END_ALPHA}\n`);
  });

  test("drops a layer that is no longer wanted and keeps the rest", () => {
    const before = spliced("", [
      { name: "alpha", body: "a" },
      { name: "beta", body: "b" },
    ]);

    expect(spliced(before, [{ name: "alpha", body: "a" }])).toBe(
      `${BEGIN_ALPHA}\na\n${END_ALPHA}\n`,
    );
  });

  test("inserts a new layer into the region rather than after the user's later prose", () => {
    const before = `${BEGIN_ALPHA}\na\n${END_ALPHA}\n\ntrailing user prose\n`;

    expect(
      spliced(before, [
        { name: "alpha", body: "a" },
        { name: "beta", body: "b" },
      ]),
    ).toBe(`${BEGIN_ALPHA}\na\n${END_ALPHA}\n${BEGIN_BETA}\nb\n${END_BETA}\n\ntrailing user prose\n`);
  });
});

describe("removing every block", () => {
  test("takes the sentinels with it", () => {
    const before = `pre\n\n${BEGIN_ALPHA}\nhello\n${END_ALPHA}\n`;

    expect(spliced(before, [])).not.toContain("NORI MANAGED BLOCK");
  });

  test("restores the file to what it was before the region was written", () => {
    // Round trip is the property that matters: switch, clear, switch has to be idempotent, or a
    // blank line accumulates in the user's instruction file on every cycle.
    const original = "pre\n\npost\n";
    const withRegion = spliced(original, [{ name: "alpha", body: "hello" }]);

    expect(spliced(withRegion, [])).toBe(original);
  });

  test("does not glue the lines on either side of the region together", () => {
    const before = `pre\n${BEGIN_ALPHA}\nhello\n${END_ALPHA}\npost\n`;

    expect(spliced(before, [])).toBe("pre\npost\n");
  });

  test("leaves a file that never had a region alone", () => {
    expect(spliced("just prose\n", [])).toBe("just prose\n");
  });
});

describe("a file whose lines end the way Windows ends them", () => {
  test("updates the region in place instead of appending a second one", () => {
    // The marker match has to tolerate the file's own line ending. Matching on an exact `\n` is why
    // the v1 client silently appended a duplicate block on every run against a CRLF file.
    const before = `pre\r\n\r\n${BEGIN_ALPHA}\r\nold\r\n${END_ALPHA}\r\n`;

    const after = spliced(before, [{ name: "alpha", body: "new" }]);

    expect(after).toBe(`pre\r\n\r\n${BEGIN_ALPHA}\r\nnew\r\n${END_ALPHA}\r\n`);
  });

  test("writes a new region with the line ending the rest of the file already uses", () => {
    expect(spliced("pre\r\n", [{ name: "alpha", body: "hello" }])).toBe(
      `pre\r\n\r\n${BEGIN_ALPHA}\r\nhello\r\n${END_ALPHA}\r\n`,
    );
  });
});

describe("a file containing a line separator that is not a newline", () => {
  test("finds the same block boundaries as the same file without one", () => {
    // U+2028 is a line terminator to a multiline regex but not to a split on \n, so a parser built
    // on `/m` desynchronises from its own line array here. It is a routine paste artifact.
    const withSeparator = `pre\u2028still pre\n${BEGIN_ALPHA}\nhello\n${END_ALPHA}\n`;

    const result = parseBlocks(withSeparator, "html", "CLAUDE.md");

    if (!result.ok) {
      throw new Error(`expected a parse, got ${result.code}: ${result.message}`);
    }
    expect(result.blocks).toEqual([{ name: "alpha", body: "hello" }]);
  });

  test("keeps it in the user's text when the region is rewritten", () => {
    const before = `pre\u2028still pre\n${BEGIN_ALPHA}\nold\n${END_ALPHA}\n`;

    expect(spliced(before, [{ name: "alpha", body: "new" }])).toBe(
      `pre\u2028still pre\n${BEGIN_ALPHA}\nnew\n${END_ALPHA}\n`,
    );
  });
});

describe("sentinels that do not pair up", () => {
  test("refuses a block that was opened and never closed", () => {
    const failure = refusal(`pre\n${BEGIN_ALPHA}\nhello\n`, [{ name: "alpha", body: "new" }]);

    expect(failure.code).toBe("BLOCK_MALFORMED");
    expect(failure.message).toContain("CLAUDE.md");
    expect(failure.message).toContain("alpha");
  });

  test("refuses a closing sentinel that never opened", () => {
    expect(refusal(`pre\nhello\n${END_ALPHA}\n`, [{ name: "alpha", body: "new" }]).code).toBe(
      "BLOCK_MALFORMED",
    );
  });

  test("refuses a closing sentinel that comes before its own opening one", () => {
    expect(
      refusal(`${END_ALPHA}\nhello\n${BEGIN_ALPHA}\n`, [{ name: "alpha", body: "new" }]).code,
    ).toBe("BLOCK_MALFORMED");
  });

  test("refuses the same layer appearing twice", () => {
    // Ansible replaces every matching block on every run; the duplicate is a signal that something
    // has already gone wrong, and picking one to keep would be guessing which.
    const before = `${BEGIN_ALPHA}\none\n${END_ALPHA}\n${BEGIN_ALPHA}\ntwo\n${END_ALPHA}\n`;

    expect(refusal(before, [{ name: "alpha", body: "new" }]).code).toBe("BLOCK_MALFORMED");
  });

  test("refuses a block opened inside another block", () => {
    const before = `${BEGIN_ALPHA}\n${BEGIN_BETA}\nb\n${END_BETA}\n${END_ALPHA}\n`;

    expect(refusal(before, [{ name: "alpha", body: "new" }]).code).toBe("BLOCK_MALFORMED");
  });

});

describe("text the user put between two blocks", () => {
  test("is refused rather than quietly relocated", () => {
    // Rewriting the region as a unit is what keeps layer order correct, but that means content
    // sitting inside it would move. Moving a user's sentence is a change outside the sentinels.
    const before = `${BEGIN_ALPHA}\na\n${END_ALPHA}\nmy own note\n${BEGIN_BETA}\nb\n${END_BETA}\n`;

    const failure = refusal(before, [
      { name: "alpha", body: "a" },
      { name: "beta", body: "b" },
    ]);

    expect(failure.code).toBe("BLOCK_INTERLEAVED");
    expect(failure.message).toContain("CLAUDE.md");
  });

  test("does not count blank lines, which the writer puts there itself", () => {
    const before = `${BEGIN_ALPHA}\na\n${END_ALPHA}\n\n${BEGIN_BETA}\nb\n${END_BETA}\n`;

    expect(
      spliced(before, [
        { name: "alpha", body: "a" },
        { name: "beta", body: "b" },
      ]),
    ).toBe(`${BEGIN_ALPHA}\na\n${END_ALPHA}\n${BEGIN_BETA}\nb\n${END_BETA}\n`);
  });
});

describe("a sentinel written inside a fenced code block", () => {
  test("is read as prose rather than as a real sentinel", () => {
    // A skillset that documents this CLI will quote these markers, and the compiled instruction
    // file then contains them. Treating the quoted copy as real corrupts the file it documents.
    const before = `\`\`\`\n${BEGIN_ALPHA}\nquoted\n${END_ALPHA}\n\`\`\`\n`;

    const result = parseBlocks(before, "html", "CLAUDE.md");

    if (!result.ok) {
      throw new Error(`expected a parse, got ${result.code}: ${result.message}`);
    }
    expect(result.blocks).toEqual([]);
  });

  test("survives untouched when a real region is written to the same file", () => {
    const before = `\`\`\`\n${BEGIN_ALPHA}\nquoted\n${END_ALPHA}\n\`\`\`\n`;

    expect(spliced(before, [{ name: "alpha", body: "real" }])).toBe(
      `${before}\n${BEGIN_ALPHA}\nreal\n${END_ALPHA}\n`,
    );
  });

  test("is not looked for in a file that has no code fences to begin with", () => {
    // `.gitignore` has no fence syntax, so a line of backticks there is just a line.
    const before = "```\n# BEGIN NORI MANAGED BLOCK: alpha\nreal\n# END NORI MANAGED BLOCK: alpha\n";

    const result = parseBlocks(before, "hash", ".gitignore");

    if (!result.ok) {
      throw new Error(`expected a parse, got ${result.code}: ${result.message}`);
    }
    expect(result.blocks).toEqual([{ name: "alpha", body: "real" }]);
  });
});

describe("reading back what was written", () => {
  test("recovers each layer's name and body exactly", () => {
    const text = spliced("user prose\n", [
      { name: "alpha", body: "one\ntwo" },
      { name: "beta", body: "" },
    ]);

    const result = parseBlocks(text, "html", "CLAUDE.md");

    if (!result.ok) {
      throw new Error(`expected a parse, got ${result.code}: ${result.message}`);
    }
    expect(result.blocks).toEqual([
      { name: "alpha", body: "one\ntwo" },
      { name: "beta", body: "" },
    ]);
  });

  test("reports a body with the newlines it was given, whatever the file uses", () => {
    // Callers hash the body to detect edits. A body that reads back as CRLF on a Windows checkout
    // and LF elsewhere would hash differently in each place for content nobody changed.
    const text = `${BEGIN_ALPHA}\r\none\r\ntwo\r\n${END_ALPHA}\r\n`;

    const result = parseBlocks(text, "html", "CLAUDE.md");

    if (!result.ok) {
      throw new Error(`expected a parse, got ${result.code}: ${result.message}`);
    }
    expect(result.blocks).toEqual([{ name: "alpha", body: "one\ntwo" }]);
  });
});
