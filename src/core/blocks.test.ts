import { describe, expect, test } from "vitest";

import { canonicalBody, parseBlocks, spliceBlocks } from "./blocks.js";

const BEGIN_ALPHA = "<!-- BEGIN NORI MANAGED BLOCK: alpha -->";
const END_ALPHA = "<!-- END NORI MANAGED BLOCK: alpha -->";
const BEGIN_BETA = "<!-- BEGIN NORI MANAGED BLOCK: beta -->";
const END_BETA = "<!-- END NORI MANAGED BLOCK: beta -->";

/**
 * The name reported in messages. Deliberately not `CLAUDE.md`: a message that hardcoded a familiar
 * filename would satisfy every assertion below without the argument ever being read.
 */
const FILE = "docs/nested/INSTRUCTIONS.md";

/** The text of a spliced file, or a thrown error naming why the splice was refused. */
const spliced = (
  text: string,
  desired: Array<{ name: string; body: string }>,
  style: "html" | "hash" = "html",
): string => {
  const result = spliceBlocks(text, desired, style, FILE);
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
  const result = spliceBlocks(text, desired, style, FILE);
  if (result.ok) {
    throw new Error(`expected a refusal, got:\n${result.text}`);
  }
  return { code: result.code, message: result.message };
};

/** The blocks a file holds, or a thrown error naming why it could not be read. */
const parsed = (
  text: string,
  style: "html" | "hash" = "html",
): Array<{ name: string; body: string }> => {
  const result = parseBlocks(text, style, FILE);
  if (!result.ok) {
    throw new Error(`expected a parse, got ${result.code}: ${result.message}`);
  }
  return result.blocks;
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

  test("writes a block with an empty body as two adjacent sentinels", () => {
    expect(spliced("", [{ name: "alpha", body: "" }])).toBe(`${BEGIN_ALPHA}\n${END_ALPHA}\n`);
  });

  test("does not add a second blank line to a body that already ends with one", () => {
    // Real compiled instruction text ends with a newline. Emitting the body verbatim would leave a
    // blank line before the closing sentinel, which then reads back as part of the body.
    expect(spliced("", [{ name: "alpha", body: "hello\n" }])).toBe(
      `${BEGIN_ALPHA}\nhello\n${END_ALPHA}\n`,
    );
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
    ).toBe(
      `${BEGIN_ALPHA}\na\n${END_ALPHA}\n${BEGIN_BETA}\nb\n${END_BETA}\n\ntrailing user prose\n`,
    );
  });
});

describe("removing every block", () => {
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

  test("leaves nothing behind when the file held the region and nothing else", () => {
    // The writer uses an empty result to decide it may delete a file it created. A stray newline
    // here would make that file look like the user's and leave it on disk forever.
    const before = `${BEGIN_ALPHA}\nhello\n${END_ALPHA}\n`;

    expect(spliced(before, [])).toBe("");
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

  test("follows the ending most of a mixed file uses rather than the first one it sees", () => {
    const mostlyCrlf = "one\ntwo\r\nthree\r\nfour\r\n";

    expect(spliced(mostlyCrlf, [{ name: "alpha", body: "hello" }])).toBe(
      `${mostlyCrlf}\r\n${BEGIN_ALPHA}\r\nhello\r\n${END_ALPHA}\r\n`,
    );
  });

  test("gives every line of a body the file's ending, not just the ones around it", () => {
    // Bodies arrive with the newlines whoever compiled them used, which is not the file's. Copying
    // a body through whole leaves a block of LF text inside a CRLF file, and the block then hashes
    // differently on the next run than the one that wrote it.
    expect(spliced("pre\r\n", [{ name: "alpha", body: "one\ntwo\nthree" }])).toBe(
      `pre\r\n\r\n${BEGIN_ALPHA}\r\none\r\ntwo\r\nthree\r\n${END_ALPHA}\r\n`,
    );
  });
});

describe("a file containing a line separator that is not a newline", () => {
  test("reads the block that follows it rather than losing track of the lines", () => {
    // U+2028 is a line terminator to a multiline regex but not to a split on \n, so a parser built
    // on `/m` desynchronises from its own line array here. It is a routine paste artifact.
    const withSeparator = `pre\u2028still pre\n${BEGIN_ALPHA}\nhello\n${END_ALPHA}\n`;

    expect(parsed(withSeparator)).toEqual([{ name: "alpha", body: "hello" }]);
  });
});

describe("sentinels that do not pair up", () => {
  test.each([
    ["a block that was opened and never closed", `pre\n${BEGIN_ALPHA}\nhello\n`],
    ["a closing sentinel that never opened", `pre\nhello\n${END_ALPHA}\n`],
    [
      "a closing sentinel that comes before its own opening one",
      `${END_ALPHA}\nhi\n${BEGIN_ALPHA}\n`,
    ],
    // Ansible replaces every matching block on every run; a duplicate is a signal that something
    // has already gone wrong, and picking one to keep would be guessing which.
    [
      "the same layer appearing twice",
      `${BEGIN_ALPHA}\na\n${END_ALPHA}\n${BEGIN_ALPHA}\nb\n${END_ALPHA}\n`,
    ],
    [
      "a block opened inside another block",
      `${BEGIN_ALPHA}\n${BEGIN_BETA}\nb\n${END_BETA}\n${END_ALPHA}\n`,
    ],
    ["a block closed under a different layer's name", `${BEGIN_ALPHA}\na\n${END_BETA}\n`],
  ])("refuses %s, naming the file and the layer", (_label, text) => {
    const failure = refusal(text, [{ name: "alpha", body: "new" }]);

    expect(failure.code).toBe("BLOCK_MALFORMED");
    expect(failure.message).toContain(FILE);
    expect(failure.message).toContain("alpha");
  });

  test("is reported when the file is only being read, not written", () => {
    const result = parseBlocks(`pre\n${BEGIN_ALPHA}\nhello\n`, "html", FILE);

    expect(result.ok).toBe(false);
  });

  test("still refuses when the caller is trying to remove every block", () => {
    // `clear` cannot safely strip a region whose boundaries are ambiguous; guessing at them is how
    // the v1 client glued the surrounding user lines together.
    expect(refusal(`pre\n${BEGIN_ALPHA}\nhello\n`, []).code).toBe("BLOCK_MALFORMED");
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
    expect(failure.message).toContain(FILE);
  });

  test("is reported when the file is only being read, too", () => {
    // A reader that called this file clean would tell the user nothing is wrong right up until the
    // next compile refuses it. The two have to agree about what is wrong with a file.
    const before = `${BEGIN_ALPHA}\na\n${END_ALPHA}\nmy own note\n${BEGIN_BETA}\nb\n${END_BETA}\n`;

    const result = parseBlocks(before, "html", FILE);

    expect(result.ok).toBe(false);
    expect(result.ok ? undefined : result.code).toBe("BLOCK_INTERLEAVED");
  });

  test.each([
    ["a blank line", ""],
    ["a line of spaces", "   "],
  ])("does not count %s as content worth preserving", (_label, filler) => {
    const before = `${BEGIN_ALPHA}\na\n${END_ALPHA}\n${filler}\n${BEGIN_BETA}\nb\n${END_BETA}\n`;

    expect(
      spliced(before, [
        { name: "alpha", body: "a" },
        { name: "beta", body: "b" },
      ]),
    ).toBe(`${BEGIN_ALPHA}\na\n${END_ALPHA}\n${BEGIN_BETA}\nb\n${END_BETA}\n`);
  });
});

describe("a body carrying a sentinel of its own", () => {
  test("is refused rather than written out to be misread later", () => {
    // Writing the body verbatim produces a file whose sentinels no longer pair up, so the damage
    // surfaces one compile after the cause.
    const failure = refusal("", [{ name: "alpha", body: `intro\n${END_ALPHA}\nmore` }]);

    expect(failure.code).toBe("BLOCK_BODY_HAS_SENTINEL");
    expect(failure.message).toContain("alpha");
  });

  test("is allowed through when the body quotes it inside a code fence of its own", () => {
    // A skillset that documents this CLI is the case the fence scan exists for. Refusing it would
    // mean the one thing the scanner was built to make possible cannot be compiled.
    const body = `use these markers:\n\`\`\`\n${BEGIN_ALPHA}\n${END_ALPHA}\n\`\`\``;

    const text = spliced("", [{ name: "alpha", body }]);

    expect(parsed(text)).toEqual([{ name: "alpha", body }]);
  });
});

describe("a body that opens a code fence and never closes it", () => {
  test("is refused, because it would swallow its own closing sentinel", () => {
    // Written out, the unclosed fence hides the END sentinel from the next scan, and the file is
    // then permanently unreadable — refusable only by hand.
    const failure = refusal("", [
      { name: "alpha", body: "see the marker:\n```\n<!-- like this -->" },
    ]);

    expect(failure.code).toBe("BLOCK_BODY_HAS_SENTINEL");
    expect(failure.message).toContain("alpha");
  });
});

describe("a file whose own unclosed code fence hides nori-skillsets' region", () => {
  test("is refused rather than given a second region below the first", () => {
    // The scanner cannot see a sentinel inside a fence, so a region that is hidden looks like no
    // region at all — and appending would add a duplicate on every single run, for ever.
    const before = `\`\`\`\n${BEGIN_ALPHA}\nold\n${END_ALPHA}\n`;

    const failure = refusal(before, [{ name: "alpha", body: "new" }]);

    expect(failure.code).toBe("BLOCK_MALFORMED");
    expect(failure.message).toContain(FILE);
  });
});

describe("the same layer asked for twice in one call", () => {
  test("is refused rather than written as two blocks the next run cannot read", () => {
    const failure = refusal("", [
      { name: "alpha", body: "a" },
      { name: "alpha", body: "b" },
    ]);

    expect(failure.code).toBe("BLOCK_MALFORMED");
    expect(failure.message).toContain("alpha");
  });
});

describe("a sentinel that is not at the start of its line", () => {
  test("is read as prose, because indenting it four spaces makes it a code block", () => {
    // Matching an indented sentinel is what would make the cheap fence scan wrong: indented code,
    // list bodies and blockquotes are all unreachable precisely because a sentinel starts at
    // column zero and occupies the whole line.
    const before = `    ${BEGIN_ALPHA}\n    quoted\n    ${END_ALPHA}\n`;

    expect(parsed(before)).toEqual([]);
  });

  test("is read as prose when something else shares the line with it", () => {
    expect(parsed(`note: ${BEGIN_ALPHA} see above\nhello\n`)).toEqual([]);
  });
});

describe("a sentinel written inside a fenced code block", () => {
  test("is read as prose rather than as a real sentinel", () => {
    // A skillset that documents this CLI will quote these markers, and the compiled instruction
    // file then contains them. Treating the quoted copy as real corrupts the file it documents.
    expect(parsed(`\`\`\`\n${BEGIN_ALPHA}\nquoted\n${END_ALPHA}\n\`\`\`\n`)).toEqual([]);
  });

  test("survives untouched when a real region is written to the same file", () => {
    const before = `\`\`\`\n${BEGIN_ALPHA}\nquoted\n${END_ALPHA}\n\`\`\`\n`;

    expect(spliced(before, [{ name: "alpha", body: "real" }])).toBe(
      `${before}\n${BEGIN_ALPHA}\nreal\n${END_ALPHA}\n`,
    );
  });

  test("is not looked for in a file that has no code fences to begin with", () => {
    // `.gitignore` has no fence syntax, so a line of backticks there is just a line.
    const before =
      "```\n# BEGIN NORI MANAGED BLOCK: alpha\nreal\n# END NORI MANAGED BLOCK: alpha\n";

    expect(parsed(before, "hash")).toEqual([{ name: "alpha", body: "real" }]);
  });

  test("stays quoted when the fence around it is longer than three backticks", () => {
    // A shorter run inside a longer fence is content, so a scanner that closes on any three
    // backticks reopens partway through the example and reads the rest of it as real.
    const before = `\`\`\`\`\n\`\`\`\n${BEGIN_ALPHA}\nquoted\n${END_ALPHA}\n\`\`\`\n\`\`\`\`\n`;

    expect(parsed(before)).toEqual([]);
  });

  test("stays quoted when a line inside the example carries a language after its backticks", () => {
    // A closing fence may not carry an info string. Accepting one ends the example early and the
    // rest of it is then read as live text.
    const before = `\`\`\`\n\`\`\` sh\n${BEGIN_ALPHA}\nquoted\n${END_ALPHA}\n\`\`\`\n`;

    expect(parsed(before)).toEqual([]);
  });

  test("stays quoted when the fence around it is opened with tildes and closed with backticks", () => {
    // Tildes and backticks do not pair, so the backtick run is content and the example runs on.
    // doctoc's scanner toggled on backticks alone, and a tilde-fenced heading showed up in every
    // table of contents it generated until the whole scanner was replaced.
    const before = `~~~\n${BEGIN_ALPHA}\nquoted\n${END_ALPHA}\n\`\`\`\n~~~\n`;

    expect(parsed(before)).toEqual([]);
  });

  test("is still real after a line of inline code that only looks like a fence", () => {
    // A backtick fence's opening line may not contain another backtick, so this is a code span in
    // a paragraph. Treating it as a fence would hide every sentinel below it.
    const before = `\`\`\` \`\`\`\n${BEGIN_ALPHA}\nreal\n${END_ALPHA}\n`;

    expect(parsed(before)).toEqual([{ name: "alpha", body: "real" }]);
  });

  test("is still real after a line of backticks indented far enough to be a code block", () => {
    // Four columns of indentation is an indented code block, not a fence. Reading it as a fence
    // opens one that never closes, and every sentinel below it becomes invisible.
    const before = `    \`\`\`\n${BEGIN_ALPHA}\nreal\n${END_ALPHA}\n`;

    expect(parsed(before)).toEqual([{ name: "alpha", body: "real" }]);
  });
});

describe("reading back what was written", () => {
  test("recovers each layer's name and body exactly", () => {
    const text = spliced("user prose\n", [
      { name: "alpha", body: "one\ntwo" },
      { name: "beta", body: "" },
    ]);

    expect(parsed(text)).toEqual([
      { name: "alpha", body: "one\ntwo" },
      { name: "beta", body: "" },
    ]);
  });

  test("normalises a body's newlines, whatever ending the file around it uses", () => {
    // Callers hash the body to detect edits. A body that read back as CRLF on a Windows checkout
    // and LF elsewhere would hash differently in each place for content nobody changed.
    const text = `${BEGIN_ALPHA}\r\none\r\ntwo\r\n${END_ALPHA}\r\n`;

    expect(parsed(text)).toEqual([{ name: "alpha", body: "one\ntwo" }]);
  });

  test("reads a block whose closing sentinel is the last line with no newline after it", () => {
    // Ansible matches its markers against a trailing separator, so a file saved without a final
    // newline never matches and gains a duplicate block on every run.
    expect(parsed(`${BEGIN_ALPHA}\nhello\n${END_ALPHA}`)).toEqual([
      { name: "alpha", body: "hello" },
    ]);
  });
});

describe("a body that ends in a blank line", () => {
  test("survives a write-then-read round trip with the same canonical form", () => {
    // The obvious way to build an instruction block is to join per-layer sections with a blank line
    // and terminate with a newline. Callers hash the canonical form on the way in and hash what
    // `parseBlocks` hands back on the way out, so a canonical form the reader cannot reproduce means
    // the block reports itself as edited on the very next run, and can then never be rewritten or
    // removed.
    const written = spliced("", [{ name: "alpha", body: "hello\n\n" }]);

    const readBack = parsed(written)[0] as { name: string; body: string };
    expect(canonicalBody(readBack.body)).toBe("hello");
    expect(canonicalBody("hello\n\n")).toBe("hello");
  });
});

describe("a layer name the sentinel pattern could never read back", () => {
  test("is refused rather than written into a file it would silently duplicate in", () => {
    // A sentinel carrying a space never matches on the next read, so the file reads as having no
    // region at all and a second copy is appended — for ever, with no refusal to show for it.
    expect(refusal("", [{ name: "my layer", body: "hi" }]).code).toBe("BLOCK_MALFORMED");
  });
});
